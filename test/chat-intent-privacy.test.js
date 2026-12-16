import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/chat-skills.js';

const {route}=globalThis.JarvisChatSkills;
const names=q=>route(q).map(x=>x.name);

test('permission, account and capacity questions do not trigger private lookups',()=>{
  for(const q of [
    'Who can see my calendar?', 'Which apps have access to my calendar?',
    'Is my calendar shared with anyone?', 'What permissions does my calendar require?',
    'Do I need to authorize my calendar?', 'What is your calendar?',
    'Can you access my calendar?', 'Is my calendar connected?',
    'How many unread emails can Gmail store?', 'How many unread emails does Gmail allow?',
    'What is your email count?', 'How many emails fit in my inbox?',
    'Who has access to my tasks?', 'Is my workspace private?',
    'When is it appropriate to check my calendar?', 'What plans are on my phone?'
  ])assert.deepEqual(names(q),[],q);
  assert.deepEqual(names('Who can see my calendar and what time is it?'),['local_time']);
});

test('unsupported dates must never silently request today or the entire unread count',()=>{
  for(const q of [
    'Check my calendar for May 29', 'What is on my calendar on Dec 24?',
    'Check my calendar on 12/24', 'Check my calendar on the 18th',
    'Any meetings on Tue?', 'Check my calendar on Oct. 8',
    'Check my calendar in 3 days', 'What’s on my calendar in two weeks?',
    'Check my calendar for 2027', 'Check my calendar on 1/1/27',
    'Check the forecast for May 5 in Toronto', 'Weather in Toronto next Sat?',
    'How many unread emails this week?', 'Any unread messages on May 24?'
  ])assert.deepEqual(names(q),[],q);
});

test('ordinary private requests and Ontario place names keep their original scope',()=>{
  assert.deepEqual(names('Can you check my calendar and show my tasks?'),['check_calendar','list_tasks']);
  assert.deepEqual(names('How many unread emails do I have?'),['check_mail']);
  assert.deepEqual(names('What’s on my calendar today?'),['check_calendar']);
  assert.deepEqual(names('Check my schedule for tomorrow'),['check_calendar']);
  for(const city of ['Toronto, ON','St. Thomas, Ontario','London, ON']){
    const [weather,calendar]=route('Weather in '+city+' today and do I have meetings tomorrow?');
    assert.deepEqual(weather.args,{location:city,day:'today'});
    assert.deepEqual(calendar.args,{day:'tomorrow'});
  }
});
