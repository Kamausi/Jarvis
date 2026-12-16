/** Server-side game adapter: Gym/OpenEnv-shaped reset/step/state. No hardware inputs. */
import {createWorld,observe,applyAction,replay,plan} from './game-engine.mjs';
export class GameSession{
 constructor(){this.world=createWorld()}
 snapshot(reward=0){const s=observe(this.world);return {schema:'jarvis.game-env.v1',observation:s,reward,terminated:s.status==='completed',truncated:s.steps>=500,trace:this.world.trace.slice(),policy:{engine:'deterministic-bfs',next:plan(this.world)},allowedActions:s.allowedActions}}
 reset(){this.world=createWorld();return this.snapshot()}
 step(action){if(typeof action!=='string'||!['up','down','left','right'].includes(action))throw Error('Unrecognized game action');if(this.world.steps>=500)throw Error('Step budget exhausted');const r=applyAction(this.world,action);if(!r.applied)throw Error(r.reason);this.world=r.state;return this.snapshot(r.receipt?.completed?10:r.receipt?.collected?2:-.01)}
 state(){return this.snapshot()}
 replay(trace){this.world=replay(trace);return this.snapshot()}
}
