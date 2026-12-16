import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'invalid_request';
  return error;
}

export function normalizeWorkspace(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Array.isArray(input.tasks) || !Array.isArray(input.messages)) {
    throw badRequest('Workspace requires tasks and messages arrays');
  }
  if (input.tasks.length > 200 || input.messages.length > 100) {
    throw badRequest('Workspace exceeds server limits');
  }

  const ids = new Set();
  const tasks = input.tasks.map((task) => {
    if (!task || typeof task.id !== 'string' || !task.id || task.id.length > 128 ||
        typeof task.text !== 'string' || !task.text.trim() || task.text.length > 160 ||
        typeof task.done !== 'boolean' || ids.has(task.id)) {
      throw badRequest('Invalid or duplicate task');
    }
    ids.add(task.id);
    return { id: task.id, text: task.text.trim(), done: task.done };
  });

  const messages = input.messages.map((message) => {
    if (!message || !['user', 'assistant'].includes(message.role) ||
        typeof message.text !== 'string' || !message.text.trim() || message.text.length > 4000) {
      throw badRequest('Invalid workspace message');
    }
    return { role: message.role, text: message.text.trim() };
  });

  return { tasks, messages };
}

function normalizeHistoryEntry(entry, { requireId = true, requireSequence = false } = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      (requireId && (typeof entry.id !== 'string' || !entry.id || entry.id.length > 128)) ||
      !['user', 'assistant'].includes(entry.role) ||
      typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 4000 ||
      (requireSequence && (!Number.isSafeInteger(entry.seq) || entry.seq < 1))) {
    throw badRequest('Invalid conversation entry');
  }

  return {
    ...(requireId ? { id: entry.id } : {}),
    role: entry.role,
    text: entry.text.trim(),
    ...(requireSequence ? {
      seq: entry.seq,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : null
    } : {})
  };
}

function freshState() {
  return {
    schemaVersion: 1,
    revision: 0,
    workspace: { tasks: [], messages: [] },
    nextSeq: 1,
    history: [],
    imports: {}
  };
}

function userFileName(uid) {
  return `${crypto.createHash('sha256').update(uid).digest('hex').slice(0, 32)}.json`;
}

function validateLoadedState(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      !Number.isSafeInteger(parsed.revision) || parsed.revision < 0 ||
      !Number.isSafeInteger(parsed.nextSeq) || parsed.nextSeq < 1 ||
      !Array.isArray(parsed.history) || !parsed.imports || typeof parsed.imports !== 'object' ||
      Array.isArray(parsed.imports)) {
    throw new Error('Invalid store file');
  }

  parsed.workspace = normalizeWorkspace(parsed.workspace);
  const seenIds = new Set();
  let previousSeq = 0;
  parsed.history = parsed.history.map((entry) => {
    const item = normalizeHistoryEntry(entry, { requireId: true, requireSequence: true });
    if (seenIds.has(item.id) || item.seq <= previousSeq) throw new Error('Invalid store history');
    seenIds.add(item.id);
    previousSeq = item.seq;
    return item;
  });
  if (parsed.nextSeq <= previousSeq) throw new Error('Invalid store sequence');

  for (const [batchId, count] of Object.entries(parsed.imports)) {
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(batchId) || !Number.isSafeInteger(count) || count < 0 || count > 100) {
      throw new Error('Invalid store imports');
    }
  }
  return parsed;
}

export class JsonWorkspaceStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.queues = new Map();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
  }

  fileFor(uid) {
    return path.join(this.dataDir, userFileName(uid));
  }

  async load(uid) {
    await this.init();
    try {
      return validateLoadedState(JSON.parse(await fs.readFile(this.fileFor(uid), 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return freshState();
      throw error;
    }
  }

  async write(uid, state) {
    await this.init();
    const file = this.fileFor(uid);
    const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    try {
      await fs.writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }

  mutate(uid, mutator) {
    const previous = this.queues.get(uid) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      const state = await this.load(uid);
      const result = await mutator(state);
      await this.write(uid, state);
      return result;
    });
    const tail = operation.catch(() => {});
    this.queues.set(uid, tail);
    tail.finally(() => {
      if (this.queues.get(uid) === tail) this.queues.delete(uid);
    });
    return operation;
  }

  async getWorkspace(uid) {
    const state = await this.load(uid);
    return {
      exists: state.revision > 0 || state.workspace.tasks.length > 0 || state.workspace.messages.length > 0,
      revision: state.revision,
      workspace: state.workspace
    };
  }

  putWorkspace(uid, expectedRevision, workspace) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw badRequest('expectedRevision must be a non-negative integer');
    }
    const normalized = normalizeWorkspace(workspace);
    return this.mutate(uid, async (state) => {
      if (state.revision !== expectedRevision) {
        const error = new Error(`Workspace revision mismatch: expected ${expectedRevision}, current ${state.revision}`);
        error.status = 409;
        error.code = 'revision_conflict';
        throw error;
      }
      state.workspace = normalized;
      state.revision += 1;
      return { revision: state.revision };
    });
  }

  async listHistory(uid, { before = null, limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        (before !== null && (!Number.isSafeInteger(before) || before < 1))) {
      throw badRequest('Invalid history page');
    }
    const state = await this.load(uid);
    const eligible = before === null ? state.history : state.history.filter((entry) => entry.seq < before);
    const messages = eligible.slice(-limit);
    const firstSeq = messages[0]?.seq ?? null;
    const hasOlder = firstSeq !== null && state.history.some((entry) => entry.seq < firstSeq);
    return { messages, nextBefore: hasOlder ? firstSeq : null };
  }

  appendHistory(uid, entry) {
    const normalized = normalizeHistoryEntry(entry);
    return this.mutate(uid, async (state) => {
      const existing = state.history.find((item) => item.id === normalized.id);
      if (existing) return { seq: existing.seq, created: false };
      const item = { ...normalized, seq: state.nextSeq++, createdAt: new Date().toISOString() };
      state.history.push(item);
      return { seq: item.seq, created: true };
    });
  }

  importHistory(uid, batchId, messages) {
    if (typeof batchId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(batchId) ||
        !Array.isArray(messages) || messages.length < 1 || messages.length > 100) {
      throw badRequest('Invalid history import');
    }
    const normalized = messages.map((entry) => normalizeHistoryEntry(entry, { requireId: false }));
    return this.mutate(uid, async (state) => {
      if (Object.prototype.hasOwnProperty.call(state.imports, batchId)) {
        return { imported: state.imports[batchId], existing: true };
      }
      let imported = 0;
      normalized.forEach((entry, index) => {
        const id = `import:${batchId}:${index}`;
        if (state.history.some((item) => item.id === id)) return;
        state.history.push({ id, ...entry, seq: state.nextSeq++, createdAt: new Date().toISOString() });
        imported += 1;
      });
      state.imports[batchId] = imported;
      return { imported, existing: false };
    });
  }
}
