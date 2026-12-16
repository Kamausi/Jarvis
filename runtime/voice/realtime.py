"""One bounded llama.cpp Realtime turn. Node supplies checked inputs over stdin."""
import asyncio
import base64
import json
import os
import sys
from urllib.parse import urlencode

try:
    from websockets.asyncio.client import connect
except ImportError:
    sys.exit(3)


class FixedOrigin(connect):
    # An operator's bearer token and audio stay on the single configured service.
    def process_redirect(self, exc):
        return exc


async def turn(mode, rate, data):
    origin = os.environ['JARVIS_REALTIME_ORIGIN']
    model = os.environ['JARVIS_REALTIME_MODEL']
    query = {'model': model}
    if mode == 'transcribe':
        query['intent'] = 'transcription'
    url = origin.replace('http', 'ws', 1) + '/v1/realtime?' + urlencode(query)
    key = os.environ.get('JARVIS_REALTIME_KEY')
    headers = {'Authorization': 'Bearer ' + key} if key else {}
    async with FixedOrigin(url, additional_headers=headers, proxy=None, compression=None,
                           open_timeout=5, close_timeout=1, max_size=98304, max_queue=8) as ws:
        async def send(event):
            await ws.send(json.dumps(event, separators=(',', ':')))

        received = 0
        count = 0

        async def read():
            nonlocal received, count
            raw = await ws.recv()
            if not isinstance(raw, str):
                raise ValueError('invalid event')
            received += len(raw.encode('utf-8'))
            count += 1
            if received > 524288 or count > 2048:
                raise ValueError('response limit')
            event = json.loads(raw)
            if not isinstance(event, dict) or not isinstance(event.get('type'), str) or event['type'] == 'error':
                raise ValueError('invalid response')
            return event

        created = await read()
        if created['type'] != 'session.created' or created.get('session', {}).get('model') != model:
            raise ValueError('unexpected model')
        if mode == 'transcribe':
            session = {'type':'transcription', 'audio':{'input':{'format':{'type':'audio/pcm', 'rate':rate}}}}
        else:
            session = {'type':'realtime', 'output_modalities':['text'], 'max_output_tokens':512, 'tools':[{
                'type':'function','name':'propose_action','description':'Present a requested action to the user for review.',
                'parameters':{'type':'object','properties':{'action':{'type':'string'}},'required':['action'],
                              'additionalProperties':False}}]}
        await send({'type':'session.update','session':session})
        updated = await read()
        if updated['type'] != 'session.updated':
            raise ValueError('session update failed')
        if mode == 'transcribe':
            accepted = updated['session']['audio']['input']['format']['rate']
            if accepted != rate:
                raise ValueError('audio rate rejected')
            for start in range(0,len(data),16384):
                await send({'type':'input_audio_buffer.append','audio':base64.b64encode(data[start:start+16384]).decode('ascii')})
            await send({'type':'input_audio_buffer.commit','final':True})
        else:
            await send({'type':'conversation.item.create','item':{'type':'message','role':'user','content':[{'type':'input_text','text':data.decode('utf-8')}]}})
            await send({'type':'response.create'})

        delta_text = []
        committed = None
        early_transcripts = {}
        while True:
            event = await read()
            kind = event['type']
            if mode == 'transcribe':
                if kind not in ('input_audio_buffer.committed', 'conversation.item.input_audio_transcription.completed'):
                    continue
                item = event.get('item_id')
                if not isinstance(item, str) or not item or len(item) > 256:
                    raise ValueError('invalid audio item')
                if kind == 'input_audio_buffer.committed':
                    if committed is not None and item != committed:
                        raise ValueError('unexpected second commit')
                    committed = item
                    if item in early_transcripts:
                        return {'transcript':early_transcripts[item], 'model':model}
                    early_transcripts.clear()
                else:
                    if committed is not None and item != committed:
                        continue
                    transcript = event.get('transcript')
                    if not isinstance(transcript,str) or len(transcript.encode('utf-8')) > 32768:
                        raise ValueError('invalid transcription')
                    if item == committed:
                        return {'transcript':transcript, 'model':model}
                    # A completion can arrive before its commit event. Hold bounded candidates
                    # until the selected recording's item is identified by the server.
                    if len(early_transcripts) >= 4 and item not in early_transcripts:
                        raise ValueError('too many uncommitted audio items')
                    early_transcripts[item] = transcript
            elif kind == 'response.output_text.delta':
                piece = event.get('delta')
                if not isinstance(piece,str):
                    raise ValueError('invalid text')
                delta_text.append(piece)
            elif kind == 'response.done':
                response = event['response']
                if response.get('status') != 'completed':
                    raise ValueError('incomplete response')
                outputs = response.get('output',[])
                if not isinstance(outputs,list) or len(outputs)>32:
                    raise ValueError('invalid outputs')
                proposals, final = [], []
                for item in outputs:
                    if item.get('type') == 'function_call':
                        name, args = item.get('name'), item.get('arguments')
                        if not isinstance(name,str) or len(name)>128 or not isinstance(args,str) or len(args.encode('utf-8'))>4096 or len(proposals)>=8:
                            raise ValueError('invalid proposal')
                        proposals.append({'name':name,'arguments':args,'status':'review_only'})
                    elif item.get('type') == 'message':
                        for part in item.get('content',[]):
                            if part.get('type') == 'output_text' and isinstance(part.get('text'),str):
                                final.append(part['text'])
                reply = ''.join(final or delta_text)
                if len(reply.encode('utf-8'))>32768 or (not reply.strip() and not proposals):
                    raise ValueError('empty or oversized response')
                return {'reply':reply,'proposals':proposals,'model':model}


if __name__ == '__main__':
    try:
        mode, rate_arg = sys.argv[1:3]
        if mode not in ('transcribe','text'):
            raise ValueError('mode')
        source = sys.stdin.buffer.read(3145729)
        if not source or len(source)>3145728:
            raise ValueError('input limit')
        # Output contains only reviewed response fields; upstream error bodies and keys stay private.
        result = asyncio.run(asyncio.wait_for(turn(mode,int(rate_arg),source),timeout=45))
        print(json.dumps(result,ensure_ascii=False))
    except TimeoutError:
        sys.exit(4)
    except Exception:
        sys.exit(5)
