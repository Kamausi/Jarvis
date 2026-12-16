"""Synthetic local realtime service, used only by the wire regression test."""
import asyncio
import base64
import json
from urllib.parse import urlparse,parse_qs
from websockets.asyncio.server import serve

async def handle(ws):
    req=ws.request
    assert req.headers.get('Authorization')=='Bearer voice-fixture-upstream'
    target=urlparse(req.path)
    assert target.path=='/v1/realtime'
    query=parse_qs(target.query)
    model=query['model'][0]
    assert model in ('fixture','mismatch')
    async def send(kind,**fields):
        await ws.send(json.dumps({'type':kind,**fields}))
    await send('session.created',session={'model':'fixture','audio':{'input':{'format':{'rate':24000}}}})
    if model=='mismatch':
        await ws.wait_closed()
        return
    session=json.loads(await ws.recv())['session']
    if session['type']=='transcription':
        assert query['intent']==['transcription']
        assert session['audio']['input']['format']['rate']==16000
    await send('session.updated',session=session)
    if session['type']=='transcription':
        pcm=bytearray()
        while True:
            event=json.loads(await ws.recv())
            if event['type']=='input_audio_buffer.commit':
                assert event['final'] is True
                break
            assert event['type']=='input_audio_buffer.append'
            pcm.extend(base64.b64decode(event['audio'],validate=True))
        assert bytes(pcm)==b'\x34\x12'*16000
        # Out-of-order/foreign events must never substitute text for the uploaded recording.
        await send('conversation.item.input_audio_transcription.completed',item_id='other',transcript='Unrelated item.')
        await send('conversation.item.input_audio_transcription.completed',item_id='captured',transcript='Review this recording.')
        await send('input_audio_buffer.committed',item_id='captured')
        await send('conversation.item.input_audio_transcription.delta',item_id='captured',delta='Review')
        await send('conversation.item.input_audio_transcription.completed',item_id='captured',transcript='Review this recording.')
    else:
        assert session['output_modalities']==['text'] and session['max_output_tokens']==512
        assert session['tools'][0]['name']=='propose_action'
        event=json.loads(await ws.recv())
        assert event['type']=='conversation.item.create'
        assert event['item']['content'][0]['text']=='Please review the task'
        assert json.loads(await ws.recv())['type']=='response.create'
        await send('response.output_text.delta',delta='Review this.')
        item={'type':'function_call','name':'propose_action','arguments':'{"action":"test review"}','call_id':'call1'}
        await send('response.output_item.added',item=item)
        await send('response.done',response={'status':'completed','output':[item,{'type':'message','content':[{'type':'output_text','text':'Review this.'}]}]})
        # No tool execution result or follow-up request may ever be sent.
        try:
            unexpected=await ws.recv()
        except Exception:
            return
        raise AssertionError(unexpected)

async def main():
    async with serve(handle,'127.0.0.1',0) as server:
        print(server.sockets[0].getsockname()[1],flush=True)
        await asyncio.Future()
asyncio.run(main())
