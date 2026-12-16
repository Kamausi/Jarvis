"""Execute one fixed data transform in a fresh, bounded QuickJS context."""
import json
import sys


# User input enters the guest only as a string value. No modules or host
# callbacks are registered. All executable source is packaged with the host.
PROGRAM = r"""
(() => {
  const { operation, rows, field, value, direction } = JSON.parse(inputText);
  const values = rows.map(row => row[field]);
  const indices = rows.map((_, index) => index);
  let result;
  switch (operation) {
    case 'sum':
      result = { value: values.reduce((total, item) => total + item, 0) };
      break;
    case 'filter':
      result = { indices: indices.filter(index => values[index] === value) };
      break;
    case 'sort': {
      const sign = direction === 'desc' ? -1 : 1;
      result = { indices: indices.sort((a,b) => sign * (values[a] - values[b]) || a-b) };
      break;
    }
    case 'group-count': {
      const groups = new Map();
      for (const item of values) groups.set(item, (groups.get(item) || 0) + 1);
      result = { groups: Array.from(groups, ([key,count]) => ({key,count})) };
      break;
    }
    default: throw new Error('Unsupported operation');
  }
  return JSON.stringify(result);
})()
"""


def respond(value):
    print(json.dumps(value, ensure_ascii=True, separators=(',', ':')))


def main():
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_CPU, (1, 1))
        resource.setrlimit(resource.RLIMIT_AS, (192 * 1024**2,) * 2)
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        import quickjs
    except (ImportError, AttributeError, OSError, ValueError):
        respond({'error': 'engine_unavailable'})
        return
    context = quickjs.Context()
    context.set_memory_limit(8 * 1024**2)
    context.set_max_stack_size(128 * 1024)
    context.set_time_limit(0.25)
    if '--probe' in sys.argv and context.eval('21 * 2') == 42:
        respond({'engine': 'QuickJS'})
        return
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        respond({'error': 'input_too_large'})
        return
    context.set('inputText', raw.decode('utf-8'))
    respond({'result': json.loads(context.eval(PROGRAM))})


if __name__ == '__main__':
    try:
        main()
    except Exception:
        respond({'error': 'worker_failed'})
