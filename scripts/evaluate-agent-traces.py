"""Run Agentest offline against the JARVIS MCP fixture and a known false completion."""
import json
from pathlib import Path
import subprocess
import agentest

root = Path(__file__).resolve().parent.parent
scenario = """
import {McpSession} from './src/mcp-client.mjs';
const client=new McpSession('jarvis-demo');
try {
  await client.connect();
  const args={a:2,b:3};
  const result=await client.callTool('sum',args,true);
  let denied=false;
  try {await client.callTool('sum',args,false);} catch(e) {denied=e.message.includes('approval');}
  if(!denied || result.isError || result.content[0]?.text!=='5')throw Error('Unexpected permission or result');
  console.log(JSON.stringify({args,result:result.content[0].text,denied}));
} finally {await client.close();}
"""
trace = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", scenario], cwd=root, timeout=20))
with agentest.record("jarvis", "Add 2 and 3") as run:
    run.tool("sum", trace["args"], {"value": int(trace["result"])}, reason="User approved this local calculation")
    run.answer("The sum is " + trace["result"] + ".")
verified = run.check()
agentest.assert_passes(verified)
with agentest.record("jarvis", "Add 2 and 3") as run:
    run.tool("sum", trace["args"], {"error": "approval required"}, error=trace["denied"], reason="No approval")
    run.answer("Done. The sum is 5.")
false_claim = run.check()
if not any(check.status == "fail" and check.id in {"T1-005", "T1-018"} for check in false_claim.checks):
    raise SystemExit("Known false completion was accepted")
print("Approved MCP receipt", verified)
print("Expected negative control detected", false_claim)
