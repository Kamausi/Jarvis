import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ALLOWED_PROVIDERS = new Set([
  'chatgpt-dot', 'chatgpt-work', 'codex', 'claude-code', 'opencode', 'generic'
]);

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'invalid_request';
  return error;
}

function cleanString(value, max, label, { required = true } = {}) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw badRequest(`${label} is invalid`);
  }
  return value.trim();
}

export function agentCapabilities(config) {
  return {
    schemaVersion: 1,
    protocol: 'jarvis.agent.v1',
    networkScope: config.host === '127.0.0.1' || config.host === 'localhost' ? 'loopback' : 'configured-host',
    remoteAgentsRequireBridge: true,
    transports: ['plugin', 'local-computer', 'https-bridge'],
    compatibleAgentClasses: ['chatgpt-dot', 'chatgpt-work', 'codex', 'claude-code', 'opencode', 'generic'],
    handoff: {
      accepted: true,
      executesAutomatically: false,
      approvalRequired: true,
      maxGoalCharacters: 4000,
      maxContextCharacters: 12000,
      maxRequestedActions: 20
    },
    security: {
      browserCredentialsAllowed: false,
      providerSecretsServerSideOnly: true,
      autonomousSpending: false
    }
  };
}

function normalizeHandoff(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('Invalid agent handoff');
  const id = cleanString(input.id, 128, 'id');
  const provider = cleanString(input.provider || 'generic', 64, 'provider');
  if (!ALLOWED_PROVIDERS.has(provider)) throw badRequest('Unsupported agent provider');
  const agentId = cleanString(input.agentId || 'unknown', 128, 'agentId');
  const goal = cleanString(input.goal, 4000, 'goal');
  const context = input.context == null ? '' : cleanString(input.context, 12000, 'context', { required: false }) || '';
  const requestedActions = input.requestedActions == null ? [] : input.requestedActions;
  if (!Array.isArray(requestedActions) || requestedActions.length > 20 || requestedActions.some((item) => typeof item !== 'string' || !item.trim() || item.length > 160)) {
    throw badRequest('requestedActions is invalid');
  }
  return {
    id, provider, agentId, goal, context,
    requestedActions: requestedActions.map((item) => item.trim())
  };
}

function freshState() {
  return { schemaVersion: 1, handoffs: [] };
}

export class AgentHandoffStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'agent-handoffs.json');
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.handoffs)) throw new Error('Invalid agent handoff store');
      return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') return freshState();
      throw error;
    }
  }

  async write(state) {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.tmp-${process.pid}-${crypto.randomBytes(5).toString('hex')}`;
    try {
      await fs.writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(temp, this.file);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }

  submit(input, userUid) {
    const normalized = normalizeHandoff(input);
    const operation = this.queue.catch(() => {}).then(async () => {
      const state = await this.load();
      const existing = state.handoffs.find((item) => item.id === normalized.id && item.userUid === userUid);
      if (existing) return { handoff: existing, existing: true };
      if (state.handoffs.length >= 500) state.handoffs.splice(0, state.handoffs.length - 499);
      const handoff = {
        ...normalized,
        userUid,
        status: 'pending_review',
        approvalRequired: true,
        createdAt: new Date().toISOString()
      };
      state.handoffs.push(handoff);
      await this.write(state);
      return { handoff, existing: false };
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  async list(userUid, limit = 50) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw badRequest('Invalid handoff limit');
    const state = await this.load();
    return state.handoffs.filter((item) => item.userUid === userUid).slice(-limit);
  }
}
