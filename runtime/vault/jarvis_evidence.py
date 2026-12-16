"""Bounded exact cosine search over approved vault references. Originals stay in the vault."""
import math
import struct
from datetime import datetime, timezone

MAX_FILES = 512


def unit_vector(values, dimensions, abort):
    if type(dimensions) != int or not 1 <= dimensions <= 4096 or not isinstance(values, list) or len(values) != dimensions:
        abort('invalid_vector', 'Embedding dimensions do not match the selected model')
    if any(type(v) not in (float, int) or not math.isfinite(v) for v in values):
        abort('invalid_vector', 'Invalid embedding components')
    norm = math.hypot(*values)
    if norm == 0 or not math.isfinite(norm):
        abort('invalid_vector', 'Embedding has no finite direction')
    return tuple(v / norm for v in values)


def operate(db, uid, cmd, body, locate, approved_source, version, abort):
    db.execute('''CREATE TABLE IF NOT EXISTS evidence_vectors (
        uid TEXT NOT NULL, ref TEXT NOT NULL, space TEXT NOT NULL,
        source_version TEXT NOT NULL, modality TEXT NOT NULL, indexed_at TEXT NOT NULL,
        vector BLOB NOT NULL, PRIMARY KEY(uid,ref))''')
    db.execute('BEGIN IMMEDIATE' if cmd in ('evidence-put', 'evidence-forget') else 'BEGIN')
    if cmd == 'evidence-forget':
        removed = db.execute('DELETE FROM evidence_vectors WHERE uid=? AND ref=?', (uid, body['ref'])).rowcount
        db.commit()
        return {'removed': bool(removed)}

    if body.get('ref'):
        current = locate(db, body)
        if current['version'] != body.get('version') or current['grantVersion'] != body.get('grantVersion'):
            abort('source_changed', 'The selected file changed. Select it again.')
    if cmd == 'evidence-put':
        count = db.execute('SELECT count(*) FROM evidence_vectors WHERE uid=? AND ref<>?',
                           (uid, body['ref'])).fetchone()[0]
        if count >= MAX_FILES:
            abort('index_full', 'Remove an indexed file before adding another.')
        stamp = datetime.now(timezone.utc).isoformat()
        unit = unit_vector(body['vector'], body['dimensions'], abort)
        vector = struct.pack('<%df' % len(unit), *unit)
        db.execute('INSERT OR REPLACE INTO evidence_vectors VALUES(?,?,?,?,?,?,?)',
                   (uid, body['ref'], body['space'], current['version'], body['modality'], stamp, vector))
        db.commit()
        return {'ref': body['ref'], 'name': current['name'], 'modality': body['modality'], 'indexedAt': stamp}

    if cmd not in ('evidence-count', 'evidence-search'):
        abort('invalid_operation', 'Unknown evidence operation')
    # A source must still exist under an active grant and match the indexed file.
    columns = 'e.ref,e.modality,e.indexed_at,e.source_version,f.name,f.rel,r.path'
    if cmd == 'evidence-search':
        columns += ',e.vector'
        query = unit_vector(body['vector'], body['dimensions'], abort)
        vector_format = struct.Struct('<%df' % len(query))
    sql = ('SELECT '+columns+' FROM evidence_vectors e JOIN files f ON f.uid=e.uid AND f.ref=e.ref '
           'JOIN roots r ON r.uid=f.uid AND r.id=f.root WHERE e.uid=? AND e.space=?')
    matches = []
    count = 0
    for row in db.execute(sql, (uid, body['space'])):
        try:
            _, stat = approved_source(row['path'], row['rel'])
        except (OSError, ValueError, RuntimeError):
            continue
        if version(stat) != row['source_version']:
            continue
        count += 1
        if cmd == 'evidence-search':
            if len(row['vector']) != vector_format.size:
                continue
            score = sum(a*b for a, b in zip(query, vector_format.unpack(row['vector'])))
            matches.append({'ref': row['ref'], 'name': row['name'], 'modality': row['modality'],
                            'score': max(-1, min(1, score)), 'indexedAt': row['indexed_at']})
    db.commit()
    if cmd == 'evidence-count':
        return {'indexed': count}
    matches.sort(key=lambda item: (-item['score'], item['ref']))
    return {'items': matches[:body['limit']]}
