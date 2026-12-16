import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const {inspect,limits} = createRequire(import.meta.url)('../public/checkpoint-inspector.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');
const field = (dtype,shape,start,end) => ({dtype,shape,data_offsets:[start,end]});
const build = (schema,payload,pad=0) => {
  const header = typeof schema === 'string' ? Buffer.from(schema) : Buffer.isBuffer(schema) ? schema : Buffer.from(JSON.stringify(schema));
  const prefix = Buffer.alloc(8);
  prefix.writeBigUInt64LE(BigInt(header.length + pad));
  return Buffer.concat([prefix,header,Buffer.alloc(pad,32),payload]);
};
const checkpoint = (bytes,name='test.safetensors') => new File([bytes],name);

test('inspector runs as an inline script without Node APIs and matches standard SHA-256 across every padding boundary',async()=>{
  const source=await readFile(new URL('../public/checkpoint-inspector.js',import.meta.url),'utf8');
  const browser={TextEncoder,TextDecoder};
  runInNewContext(source,browser);
  for(let pad=0; pad<64; ++pad) {
    const bytes=build({bias:field('F32',[],0,4)},Buffer.from([0,0,128,63]),pad);
    const result=await browser.CheckpointInspector.inspect(checkpoint(bytes));
    assert.equal(result.sha256,sha(bytes));
    assert.equal(result.structureHash,sha('[["bias",[],"F32"]]'));
    assert.equal(result.summaryVector[25],1);
    assert.equal(result.parameters,1);
    assert.equal(result.blocks256,1);
  }
});

test('weight statistics handle unaligned F16, F32, BF16, F64, mixed metadata, scalars and empty tensors',async()=>{
  const payload=Buffer.alloc(33);
  payload.writeUInt8(1);
  payload.writeUInt16LE(0x3c00,1); // +1
  payload.writeUInt16LE(0x8000,3); // -0
  payload.writeUInt16LE(0x0001,5); // smallest positive F16
  payload.writeUInt16LE(0xc000,7); // -2 in BF16
  payload.writeDoubleLE(Number.MIN_VALUE,9);
  payload.writeDoubleLE(-512,17);
  payload.writeFloatLE(-0.5,25);
  payload.writeFloatLE(0,29);
  const header={
    z:field('U8',[],0,1),a:field('F16',[3],1,7),b:field('BF16',[1,1],7,9),
    c:field('F64',[2],9,25),d:field('F32',[2],25,33),empty:field('F32',[0,4],33,33),
    __metadata__:{note:'Non-tensor metadata, “🧠” or even }" : {[]'}
  };
  const result=await inspect(checkpoint(build(header,payload)));
  assert.equal(result.tensors,6);
  assert.equal(result.parameters,9);
  assert.equal(result.floatParameters,8);
  assert.equal(result.blocks256,4);
  assert.deepEqual(result.dtypes,{F16:1,BF16:1,F64:1,F32:2,U8:1});
  const bins = Array(65).fill(0);
  for(const index of [25,0,1,58,1,64,56,0])bins[index]++;
  const norm=Math.hypot(...bins);
  assert.deepEqual(result.summaryVector,bins.map(n=>n/norm));
  const reordered=Object.fromEntries(Object.entries(header).reverse());
  delete reordered.__metadata__;
  const second=await inspect(checkpoint(build(reordered,payload)));
  assert.notEqual(result.sha256,second.sha256);
  assert.equal(result.structureHash,second.structureHash);
  assert.deepEqual(result.summaryVector,second.summaryVector);
  reordered.b.shape=[1];
  assert.notEqual(result.structureHash,(await inspect(checkpoint(build(reordered,payload)))).structureHash);
});

test('bounded reads are contiguous and accurate across large headers and misaligned tensor chunk boundaries',async()=>{
  const count=2*limits.chunk/4+7;
  const bytes=build({a:field('U8',[],0,1),b:field('F32',[count],1,4*count+1)},Buffer.alloc(4*count+1),limits.chunk);
  const progress=[];
  let cursor=0,reads=0;
  const file={size:bytes.length,slice(a,b){
    assert.equal(a,cursor);
    assert.ok(b-a<=limits.chunk && a<b);
    cursor=b; ++reads;
    return new Blob([bytes.subarray(a,b)]);
  }};
  const result=await inspect(file,{onProgress:x=>progress.push(x)});
  assert.equal(cursor,bytes.length);
  assert.ok(reads>4);
  assert.equal(result.sha256,sha(bytes));
  assert.equal(result.summaryVector[0],1);
  assert.equal(Math.hypot(...result.summaryVector),1);
  assert.equal(result.blocks256,Math.ceil(count/256));
  assert.equal(progress[0],0);
  assert.equal(progress.at(-1),1);
  assert.deepEqual(progress,[...progress].sort((a,b)=>a-b));
});

test('integer-only metadata returns no learned or fabricated vector and cancellation stops further reads',async()=>{
  const file=checkpoint(build({id:field('I64',[],0,8)},Buffer.alloc(8)));
  const result=await inspect(file);
  assert.equal(result.summaryVector,null);
  assert.equal(result.blocks256,0);
  assert.equal(result.floatParameters,0);
  const controller=new AbortController();
  await assert.rejects(inspect(file,{signal:controller.signal,onProgress(value){if(value>0)controller.abort();}}),{name:'AbortError'});
  await assert.rejects(inspect({size:120,slice:()=>new Blob([Buffer.alloc(1)])}),/Short/);
  await assert.rejects(inspect({size:limits.file+1,slice(){assert.fail()}}),/16 GiB/);
});

test('invalid names, unsafe formats, duplicate JSON keys and invalid ranges fail before comparison',async()=>{
  const one=field('F32',[1],0,4),payload=Buffer.alloc(4);
  const valid=build({x:one},payload);
  await assert.rejects(inspect(checkpoint(valid,'unsafe.pt')),/safetensors/);
  const overflow=Buffer.from(valid);
  overflow[4]=1;
  await assert.rejects(inspect(checkpoint(overflow)),/header/);
  for(const schema of [
    Buffer.from([123,255,125]),{},[],{__metadata__:{bad:12},x:one},
    '{"x":{},"\\u0078":'+JSON.stringify(one)+'}',
    '{"x":{"dtype":"F64","dtype":"F32","shape":[1],"data_offsets":[0,4]}}',
    '{"x":{"dtype":"F32","shape":[1.00000000000000001],"data_offsets":[0,4]}}',
    {x:{...one,dtype:'toString'}},{x:{...one,dtype:'Q4'}},
    {x:{...one,shape:[1,-1]}},{x:{...one,shape:[1.25]}},{x:{...one,shape:[Number.MAX_SAFE_INTEGER,2]}},
    {x:{...one,shape:Array(65).fill(1)}},{x:field('U8',[4],1,5)},
    {x:field('U8',[3],1,4)},{x:field('U8',[3],0,3)},{x:one,y:one},
    {x:field('F16',[],0,4)},{x:field('F16',[1],3,1)},{x:field('F16',[1],-1,1)},
    {x:{...one,extra:0}},{x:{...one,data_offsets:[0,4,8]}}
  ])await assert.rejects(inspect(checkpoint(build(schema,payload))));
});

test('all supported floating-point types reject NaN and infinity',async()=>{
  for(const [dtype,hex] of [['F32','0000807f'],['F16','00fc'],['BF16','c07f'],['F64','000000000000f87f']]){
    const payload=Buffer.from(hex,'hex');
    const bytes=build({w:field(dtype,[],0,payload.length)},payload);
    await assert.rejects(inspect(checkpoint(bytes)),/NaN or infinity/);
  }
});
