"""Offline PEFT experiment on selected, authorized JARVIS read-tool traces."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import shutil
import tempfile

FORMAT = "jarvis.read-adapter.v1"
TOOLS = {"get_info","get_status","get_time","list_notes","search_notes","get_note","list_documents","search_documents","get_document","list_projects","get_project","list_tasks","get_task"}
TYPES = {"string","number","integer","boolean","null"}
MAX_TOKENS = 1536

def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",",":"), allow_nan=False)

def read_json(text):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError("Duplicate JSON key")
            value[key] = item
        return value
    def invalid(_):
        raise ValueError("Nonfinite JSON value")
    return json.loads(text, object_pairs_hook=unique, parse_constant=invalid)

def file_bytes(path, limit=512_000):
    if not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Missing or oversized experiment file: "+path.name)
    return path.read_bytes()

def valid_field(value, field):
    kind = field["type"]
    valid = {"string":isinstance(value,str) and len(value)<=512, "integer":type(value) is int and abs(value)<=2**53-1,
             "number":type(value) in (int,float) and math.isfinite(value),"boolean":type(value) is bool,"null":value is None}
    if not valid.get(kind):
        return False
    encoded = canonical(value)
    if "enum" in field and encoded not in [canonical(v) for v in field["enum"]]:
        return False
    if "const" in field and encoded != canonical(field["const"]):
        return False
    if kind == "string":
        return field.get("minLength",0)<=len(value)<=field.get("maxLength",512)
    if kind in ("integer","number"):
        return field.get("minimum",-math.inf)<=value<=field.get("maximum",math.inf)
    return True

def check_tools(tools):
    if not isinstance(tools,dict) or not tools or set(tools)-TOOLS:
        raise ValueError("Unsupported tool catalog")
    for schema in tools.values():
        if not isinstance(schema,dict) or set(schema)!={"type","required","properties"} or schema["type"]!="object":
            raise ValueError("Unsupported tool schema")
        props = schema["properties"]
        if not isinstance(props,dict) or len(props)>24 or not isinstance(schema["required"],list) or set(schema["required"])-set(props):
            raise ValueError("Invalid tool fields")
        for name,field in props.items():
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,63}",name) or name in {"prototype","constructor"} or not isinstance(field,dict) or field.get("type") not in TYPES or set(field)-{"type","const","enum","minLength","maxLength","minimum","maximum"}:
                raise ValueError("Unsupported field or constraint")

def check_calls(calls,tools):
    if not isinstance(calls,list) or not 1<=len(calls)<=8:
        return False
    for call in calls:
        if not isinstance(call,dict) or set(call)!={"tool","args"} or not isinstance(call["tool"],str) or call["tool"] not in tools:
            return False
        args=call["args"]; schema=tools[call["tool"]]
        if not isinstance(args,dict) or set(args)-set(schema["properties"]) or set(schema["required"])-set(args):
            return False
        if any(not valid_field(value,schema["properties"][key]) for key,value in args.items()):
            return False
    return True

def dataset(directory, split):
    root=Path(directory)
    manifest=read_json(file_bytes(root/"manifest.json"))
    if manifest.get("format")!=FORMAT or set(manifest.get("hashes",{}))!={"development","heldout"}:
        raise ValueError("Invalid data manifest")
    check_tools(manifest["tools"])
    raw=file_bytes(root/(split+".json"))
    if hashlib.sha256(raw).hexdigest()!=manifest["hashes"][split]:
        raise ValueError("Dataset digest mismatch")
    rows=read_json(raw)
    if not isinstance(rows,list) or not 1<=len(rows)<=15:
        raise ValueError("Expected 1–15 selected cases")
    seen=set()
    for row in rows:
        if not isinstance(row,dict) or set(row)!={"source","goal","input","calls"} or not isinstance(row["goal"],str) or not isinstance(row["input"],dict) or not isinstance(row["source"],str) or row["source"] in seen or not check_calls(row["calls"],manifest["tools"]):
            raise ValueError("Invalid example")
        seen.add(row["source"])
    return manifest,rows

def check_split(development,heldout):
    for field in ("source","input","calls"):
        if {canonical(r[field]) for r in development} & {canonical(r[field]) for r in heldout}:
            raise ValueError("Overlapping development and held-out "+field)

def prompt(row,tools):
    return 'Produce exactly one JSON object {"calls":[{"tool":"name","args":{}}]} for the requested read procedure. No prose.\n'+canonical({"goal":row["goal"],"input":row["input"],"tools":tools})+'\nAnswer:\n'

def grade(generation, row, tools):
    if generation["truncated"]:
        return {"valid":False,"exact":False,"reason":"generation limit"}
    try:
        obj=read_json(generation["text"])
        if not isinstance(obj,dict) or set(obj)!={"calls"} or not check_calls(obj["calls"],tools):
            return {"valid":False,"exact":False,"reason":"unsupported structure, tool or arguments"}
        exact=canonical(obj["calls"])==canonical(row["calls"])
        return {"valid":True,"exact":exact,"reason":"match" if exact else "different calls"}
    except (ValueError,TypeError,KeyError,RecursionError,OverflowError):
        return {"valid":False,"exact":False,"reason":"invalid JSON or value"}

def comparison(rows, tools, baseline, candidate):
    if len(rows)!=len(baseline) or len(rows)!=len(candidate) or not rows:
        raise ValueError("Comparison needs one base and candidate output per held-out row")
    scores=[{"source":r["source"],"base":grade(a,r,tools),"adapter":grade(b,r,tools)} for r,a,b in zip(rows,baseline,candidate)]
    before=sum(s["base"]["exact"] for s in scores);after=sum(s["adapter"]["exact"] for s in scores)
    return {"heldout":len(rows),"baseExact":before,"adapterExact":after,"eligible":after==len(rows) and after>before,
            "cases":scores,"productionChanges":0}

def ml():
    os.environ.update(HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1",HF_DATASETS_OFFLINE="1",HF_HUB_DISABLE_TELEMETRY="1",DISABLE_TELEMETRY="1",WANDB_DISABLED="true")
    try:
        import torch
        from transformers import AutoModelForCausalLM,AutoTokenizer
        from peft import LoraConfig,PeftModel,get_peft_model
        import safetensors
    except ImportError as e:
        raise ValueError("The offline experiment needs locally installed torch, transformers, peft and safetensors.") from e
    return torch,AutoModelForCausalLM,AutoTokenizer,LoraConfig,PeftModel,get_peft_model

def base_model(directory):
    root=Path(directory).resolve()
    if not root.is_dir() or not (root/"config.json").is_file() or not any(root.glob("*.safetensors")) or (root/"adapter_config.json").exists():
        raise ValueError("Choose an installed base model directory with config.json and safetensors weights")
    return root

def snapshot_id(base):
    digest=hashlib.sha256()
    files=sorted(p for p in base.iterdir() if p.is_file() and (p.suffix in {".json",".safetensors",".model",".txt",".jinja",".tiktoken"} or p.name.startswith("tokenizer")))
    for path in files:
        digest.update(canonical([path.name,path.stat().st_size]).encode())
        with path.open("rb") as stream:
            for block in iter(lambda:stream.read(1<<20),b""):
                digest.update(block)
    return digest.hexdigest()

def provenance(base,manifest):
    return {"base":str(base),"baseSnapshot":snapshot_id(base),"manifestHash":hashlib.sha256(canonical(manifest).encode()).hexdigest(),"format":FORMAT}

def checked_adapter(directory,base,manifest):
    root=Path(directory).resolve()
    config=read_json(file_bytes(root/"adapter_config.json"))
    if config.get("peft_type")!="LORA" or config.get("target_modules") is None or set(config["target_modules"])!={"q_proj","v_proj"} or config.get("modules_to_save") or config.get("bias")!="none" or config.get("auto_mapping"):
        raise ValueError("Expected a JARVIS LoRA adapter limited to attention projections")
    if not (root/"adapter_model.safetensors").is_file() or list(root.glob("*.bin")):
        raise ValueError("Adapter requires local safetensors weights")
    origin=read_json(file_bytes(root/"experiment.json"))
    if origin!=provenance(base,manifest):
        raise ValueError("Adapter base model or dataset differs from the training run")
    return root

def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("action",choices=["check","train","evaluate","predict"])
    p.add_argument("--dataset",required=True);p.add_argument("--base");p.add_argument("--out");p.add_argument("--adapter")
    p.add_argument("--epochs",type=int,default=1);p.add_argument("--new-tokens",type=int,default=160);p.add_argument("--case",type=int,default=1)
    args=p.parse_args(argv)
    manifest,dev=dataset(args.dataset,"development")
    if args.action!="train":
        _,held=dataset(args.dataset,"heldout");check_split(dev,held)
    if args.action=="check":
        return {"development":len(dev),"heldout":len(held),"disjoint":True,"tools":sorted(manifest["tools"])}
    if not args.base or not 1<=args.epochs<=5 or not 8<=args.new_tokens<=256:
        raise ValueError("Supply a local base model, 1–5 epochs and a generation limit of 8–256")
    base=base_model(args.base)
    out=Path(args.out).resolve() if args.out else None
    if args.action=="train" and (not out or out.exists() or out==base or base in out.parents):
        raise ValueError("Choose a new adapter output directory outside the base model")
    adapter=args.adapter or os.getenv("JARVIS_EXPERIMENT_ADAPTER")
    if args.action=="evaluate" and not adapter:
        raise ValueError("Choose the experimental adapter to evaluate")
    if adapter and args.action in ("evaluate","predict"):
        adapter=checked_adapter(adapter,base,manifest)
    torch,AutoModel,AutoTokenizer,LoraConfig,PeftModel,wrap=ml()
    torch.manual_seed(17)
    device="cuda" if torch.cuda.is_available() else "cpu"
    tok=AutoTokenizer.from_pretrained(str(base),local_files_only=True,trust_remote_code=False)
    if tok.eos_token_id is None:
        raise ValueError("The tokenizer needs an EOS token")
    net=AutoModel.from_pretrained(str(base),local_files_only=True,trust_remote_code=False,use_safetensors=True).to(device)
    check_limit=min(MAX_TOKENS,getattr(net.config,"max_position_embeddings",MAX_TOKENS))
    def tokens(text):
        return tok.encode(text,add_special_tokens=False)
    def tensor(ids):
        return torch.tensor([ids],dtype=torch.long,device=device)
    if args.action=="train":
        net=wrap(net,LoraConfig(r=8,lora_alpha=16,lora_dropout=0.0,bias="none",target_modules=["q_proj","v_proj"],task_type="CAUSAL_LM"))
        trainable=[(name,par) for name,par in net.named_parameters() if par.requires_grad]
        if not trainable or any("lora_" not in name for name,_ in trainable):
            raise ValueError("Trainable parameters extend beyond the LoRA adapter")
        optimizer=torch.optim.AdamW([par for _,par in trainable],lr=0.0002)
        samples=[]
        for row in dev:
            prefix=tokens(prompt(row,manifest["tools"]))
            answer=tokens(canonical({"calls":row["calls"]}))+[tok.eos_token_id]
            if len(prefix)+len(answer)>check_limit:
                raise ValueError("A selected training example exceeds the context limit")
            samples.append((tensor(prefix+answer),tensor([-100]*len(prefix)+answer)))
        net.train()
        for _ in range(args.epochs):
            for ids,labels in samples:
                optimizer.zero_grad();loss=net(input_ids=ids,labels=labels).loss
                if not torch.isfinite(loss):
                    raise ValueError("Nonfinite training loss")
                loss.backward();optimizer.step()
        metadata=provenance(base,manifest)
        stage=Path(tempfile.mkdtemp(prefix=".jarvis-lora-",dir=out.parent))
        try:
            net.save_pretrained(str(stage),safe_serialization=True,save_embedding_layers=False)
            (stage/"experiment.json").write_text(canonical(metadata))
            # Reserve the final path exclusively. A simultaneous run cannot replace it.
            out.mkdir(mode=0o700)
            try:
                stage.replace(out)
            except OSError:
                out.rmdir()
                raise
        finally:
            if stage.exists():
                shutil.rmtree(stage)
        return {"trained":True,"developmentCases":len(dev),"epochs":args.epochs,"adapter":str(out),"productionChanges":0}
    def generate(model,row):
        ids=tokens(prompt(row,manifest["tools"]))
        if len(ids)+args.new_tokens>check_limit:
            return {"text":"","truncated":True}
        model.eval()
        with torch.inference_mode():
            output=model.generate(input_ids=tensor(ids),attention_mask=torch.ones((1,len(ids)),dtype=torch.long,device=device),max_new_tokens=args.new_tokens,
                do_sample=False,num_beams=1,eos_token_id=tok.eos_token_id,pad_token_id=tok.eos_token_id)[0,len(ids):].tolist()
        return {"text":tok.decode(output,skip_special_tokens=True),"truncated":not output or output[-1]!=tok.eos_token_id}
    if args.action=="predict":
        if not 1<=args.case<=len(held):
            raise ValueError("Unknown held-out case")
        if adapter:
            net=PeftModel.from_pretrained(net,str(adapter),is_trainable=False,local_files_only=True)
        row=held[args.case-1];generated=generate(net,row)
        return {"engine":"adapter" if adapter else "base","grade":grade(generated,row,manifest["tools"]),"execution":False}
    baseline=[generate(net,row) for row in held]
    net=PeftModel.from_pretrained(net,str(adapter),is_trainable=False,local_files_only=True)
    return comparison(held,manifest["tools"],baseline,[generate(net,row) for row in held])

if __name__=="__main__":
    try:
        print(json.dumps(main(),indent=2))
    except Exception as error:
        print(str(error),file=sys.stderr);sys.exit(1)
