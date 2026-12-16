#!/usr/bin/env python3
"""Optional PPO trainer using Stable-Baselines3; writes trained model into user-provided local path."""
import argparse
from pathlib import Path
from gym_adapter import JarvisArenaEnv
from stable_baselines3 import PPO

def main():
 p=argparse.ArgumentParser();p.add_argument('--steps',type=int,default=20000);p.add_argument('--output',type=Path,required=True);args=p.parse_args()
 if not 1000<=args.steps<=2_000_000:raise ValueError('Training steps outside configured limits')
 env=JarvisArenaEnv();model=PPO('MlpPolicy',env,verbose=0,seed=37,n_steps=256,batch_size=64)
 model.learn(total_timesteps=args.steps);args.output.parent.mkdir(parents=True,exist_ok=True);model.save(str(args.output));env.close()
 print('Saved PPO model to',args.output)
if __name__=='__main__':main()
