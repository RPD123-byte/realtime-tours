import {expect,test} from 'bun:test';
import {claudeControls} from '../src/pipeline/claude-controls';
test('explicit thinking-off applies to research as well as writing without changing parent settings',()=>{
 const env={NARRATIVE_THINKING:'off',NARRATIVE_EFFORT:'low',CLAUDE_CODE_DISABLE_THINKING:'1'};
 const result=claudeControls(env);
 expect(result.args).toEqual(['--settings','{"alwaysThinkingEnabled":false}','--effort','low']);
 expect(result.env.MAX_THINKING_TOKENS).toBe('0');
 expect(result.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('low');
 expect(result.env.CLAUDE_CODE_DISABLE_THINKING).toBeUndefined();
 expect(env.CLAUDE_CODE_DISABLE_THINKING).toBe('1');
});
test('unconfigured callers keep their existing behavior and invalid effort is never passed',()=>{
 expect(claudeControls({}).args).toEqual([]);
 expect(claudeControls({NARRATIVE_EFFORT:'bogus'}).args).toEqual([]);
});
