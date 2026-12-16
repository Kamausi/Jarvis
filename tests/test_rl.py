import unittest,sys, pathlib,tempfile,json
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'src'/'rl'))
from train import train,GridEnvironment,run_policy
class RLTests(unittest.TestCase):
 def test_environment_collects_and_finishes(self):
  e=GridEnvironment()
  self.assertEqual(e.reset(),(1,1,0))
  state,reward,done=e.step(2)
  self.assertFalse(done)
  self.assertEqual(state,(1,1,0))
  self.assertLess(reward,0)
 def test_learning_exports_policy_and_greedy_replay(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d)/'policy.json'
   result=train(episodes=3500,seed=37,output=p)
   self.assertEqual(result['schema'],'jarvis.rl.tabular.v1')
   self.assertTrue(p.is_file())
   report=run_policy(result,max_steps=120)
   self.assertTrue(report['completed'], report)
   self.assertGreater(report['steps'],0)
   self.assertLessEqual(report['steps'],120)
if __name__=='__main__':unittest.main()
