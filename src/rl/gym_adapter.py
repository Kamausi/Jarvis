"""Gymnasium adapter for JARVIS Arena. Optional Gymnasium dependency, no device control."""
from __future__ import annotations
from train import GridEnvironment
try:
 import gymnasium as gym
 from gymnasium import spaces
 import numpy as np
except ImportError as exc:
 raise RuntimeError('Enable Gymnasium via JARVIS Setup & Skills to use this optional adapter') from exc

class JarvisArenaEnv(gym.Env):
 metadata={'render_modes':['ansi']}
 def __init__(self,render_mode=None):
  super().__init__();self.engine=GridEnvironment();self.action_space=spaces.Discrete(4)
  self.observation_space=spaces.MultiDiscrete([11,7,4]);self.render_mode=render_mode;self.limit=150
 def _observation(self):return np.array(self.engine.state(),dtype=np.int64)
 def reset(self,*,seed=None,options=None):
  super().reset(seed=seed);self.engine.reset();return self._observation(),{'action_names':['up','down','left','right']}
 def step(self,action):
  st,reward,done=self.engine.step(int(action));return self._observation(),float(reward),bool(done),self.engine.steps>=self.limit,{'step':self.engine.steps}
 def render(self):
  if self.render_mode=='ansi':return f'JARVIS: {self.engine.state()}, steps={self.engine.steps}'
 def close(self):pass
