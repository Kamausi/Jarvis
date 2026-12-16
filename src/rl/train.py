#!/usr/bin/env python3
"""Dependency-free tabular Q-learning for JARVIS's own 2D test arena.
Policy training is real: actions receive environmental rewards and update Q-values.
The world never issues OS, keyboard, network, or game-process input.
"""
from __future__ import annotations
import argparse, json, math, pathlib, random, sys, time
MAP=[
 '###########',
 '#S....#...#',
 '#.##..#.#.#',
 '#...B...#.#',
 '#.##.#....#',
 '#...B....E#',
 '###########'
]
ACTIONS=((0,-1),(0,1),(-1,0),(1,0))
BEACONS=((4,3),(4,5)); EXIT=(9,5); ALL=(1<<len(BEACONS))-1
class GridEnvironment:
 def __init__(self):self.reset()
 def reset(self):self.x,self.y,self.mask,self.steps=1,1,0,0;return self.state()
 def state(self):return self.x,self.y,self.mask
 def step(self,action:int):
  if type(action)!=int or not 0<=action<4:raise ValueError('Invalid action')
  nx,ny=self.x+ACTIONS[action][0],self.y+ACTIONS[action][1]
  self.steps+=1
  if MAP[ny][nx]=='#':return self.state(),-0.3,False
  targets=[p for i,p in enumerate(BEACONS) if not self.mask&(1<<i)] or [EXIT]
  before=min(abs(self.x-a)+abs(self.y-b) for a,b in targets)
  self.x,self.y=nx,ny
  bonus=0
  for i,p in enumerate(BEACONS):
   if (nx,ny)==p and not self.mask&(1<<i):self.mask|=1<<i;bonus+=4
  if self.mask==ALL and (nx,ny)==EXIT:return self.state(),20,True
  targets=[p for i,p in enumerate(BEACONS) if not self.mask&(1<<i)] or [EXIT]
  after=min(abs(nx-a)+abs(ny-b) for a,b in targets)
  return self.state(),bonus-0.025+(before-after)*0.09,False

def train(episodes=3500,seed=37,output=None,on_progress=None):
 if type(episodes)!=int or not 100<=episodes<=20000:raise ValueError('Allowed episodes 100..20000')
 r=random.Random(seed);world=GridEnvironment();q={};scores=[];successes=0
 def row(s):return q.setdefault(','.join(map(str,s)),[0.,0.,0.,0.])
 for ep in range(episodes):
  state=world.reset();total=0.;epsilon=max(.04,.95*(.997**ep))
  for step in range(120):
   if r.random()<epsilon:action=r.randrange(4)
   else:
    vals=row(state);best=max(vals);choices=[i for i,x in enumerate(vals) if x==best];action=r.choice(choices)
   new,reward,done=world.step(action);old=row(state);old[action]+=0.32*(reward+(.95*max(row(new)) if not done else 0)-old[action]);total+=reward;state=new
   if done:successes+=1;break
  scores.append(round(total,3))
  if on_progress and ((ep+1)%max(1,episodes//20)==0 or ep==episodes-1):on_progress({'event':'progress','episode':ep+1,'episodes':episodes,'successes':successes,'lastReward':total})
 result={'schema':'jarvis.rl.tabular.v1','algorithm':'q-learning','environment':'jarvis-game-arena-v1','episodes':episodes,'successes':successes,'seed':seed,'q':q,'trainedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
 if output:
  output=pathlib.Path(output);output.parent.mkdir(parents=True,exist_ok=True);temp=output.with_name(output.name+'.pending');temp.write_text(json.dumps(result,separators=(',',':')));temp.replace(output)
 return result

def run_policy(policy,max_steps=120):
 env=GridEnvironment();env.reset();visited=[]
 for _ in range(max_steps):
  key=','.join(map(str,env.state()));row=policy['q'].get(key,[0.,0.,0.,0.]);action=max(range(4),key=lambda i:(row[i],-i));s,reward,done=env.step(action);visited.append(action)
  if done:return {'completed':True,'steps':len(visited),'actionIds':visited,'state':s}
 return {'completed':False,'steps':len(visited),'actionIds':visited,'state':env.state()}

def main():
 p=argparse.ArgumentParser();p.add_argument('--episodes',type=int,default=3500);p.add_argument('--seed',type=int,default=37);p.add_argument('--output',type=pathlib.Path,required=True);a=p.parse_args()
 def emit(data):print(json.dumps(data),flush=True)
 policy=train(a.episodes,a.seed,a.output,emit);emit({'event':'complete','episodes':policy['episodes'],'successes':policy['successes'],'replay':run_policy(policy)})
if __name__=='__main__':main()
