// Child process used to interrupt the gateway after an independent HTTP service commits an edit.
import {createWorkbench} from '../../server.mjs';
const [store,upstream,mode]=process.argv.slice(2);
const key={type:'string'};
const tools=[
 {name:'set_status',inputSchema:{type:'object',properties:{value:key,operationId:key}}},
 {name:'get_receipt',inputSchema:{type:'object',properties:{operationId:key}},annotations:{readOnlyHint:true}}
];
const connection={id:'records',url:upstream,allowReadOnlyTools:['get_receipt']};
if(mode==='keyed')connection.effectContracts=[{tool:'set_status',keyArgument:'operationId',retentionSeconds:900,receiptTool:'get_receipt'}];
const adapter={inspect:async()=>tools,execute:async(id,name,args)=>{
 const r=await fetch(upstream,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name,args})});return r.json();
}};
const wb=createWorkbench({jobStore:store,connections:[connection],adapter,secret:'private-test-owner',mutations:true,approvalSecret:'private-test-approval'});
wb.server.listen(0,'127.0.0.1',()=>process.send(wb.server.address().port));
