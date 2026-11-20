import {expect,test} from 'bun:test';
import {ResearchQueue} from '../src/research-queue';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function fixture(concurrency=1){
 const started:string[]=[],dropped:string[]=[],finish=new Map<string,()=>void>();
 const q=new ResearchQueue<string>(id=>new Promise<void>(resolve=>{started.push(id);finish.set(id,resolve);}),id=>dropped.push(id),concurrency);
 return {q,started,dropped,finish};
}
test('turning replaces unstarted work before discovery, and preserves running work',async()=>{
 const {q,started,dropped,finish}=fixture();
 q.replace('phone',[{id:'running',priority:1},{id:'old',priority:2}]);await tick();
 q.replace('phone',[{id:'running',priority:1},{id:'new',priority:2}]);
 expect(dropped).toEqual(['old']);expect(started).toEqual(['running']);
 finish.get('running')!();await tick();expect(started).toEqual(['running','new']);
 finish.get('new')!();await tick();
});
test('another phone keeps shared queued research alive',async()=>{
 const {q,started,finish}=fixture();
 q.replace('a',[{id:'running',priority:1},{id:'shared',priority:2}]);
 q.replace('b',[{id:'shared',priority:1}]);await tick();
 q.remove('a');expect(q.has('shared')).toBe(true);
 finish.get('running')!();await tick();expect(started).toEqual(['running','shared']);
 finish.get('shared')!();await tick();
});
test('the new current block gets the reserved slot, and priority is recomputed after replacement',async()=>{
 const {q,started,finish}=fixture();
 q.replace('phone',[{id:'prefetch-running',priority:1},{id:'old-current',priority:0},{id:'old-next',priority:2}]);await tick();
 // Current starts first; the other work waits while the single base worker is occupied.
 expect(started).toEqual(['old-current']);
 q.replace('phone',[{id:'new-current',priority:0},{id:'prefetch-running',priority:1}]);await tick();
 expect(started).toEqual(['old-current','new-current']);expect(q.info().running).toBe(2);
 finish.get('old-current')!();finish.get('new-current')!();await tick();
 expect(started).toContain('prefetch-running');finish.get('prefetch-running')!();await tick();
});
test('disconnect removes every queued job but lets already-started research finish',async()=>{
 const {q,started,finish}=fixture();
 q.replace('phone',[{id:'running',priority:1},{id:'queued',priority:2}]);await tick();q.remove('phone');
 expect(q.info().queued).toEqual([]);finish.get('running')!();await tick();expect(started).toEqual(['running']);
});

test('legacy requests do not resurrect completed jobs when the client requests another block',async()=>{
 const {q,started,finish}=fixture();
 q.append('phone',{id:'done',priority:1});await tick();finish.get('done')!();await tick();
 q.append('phone',{id:'next',priority:1});await tick();expect(started).toEqual(['done','next']);
 finish.get('next')!();await tick();
});
