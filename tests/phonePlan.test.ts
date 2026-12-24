import { test } from "node:test";
import assert from "node:assert/strict";
import { phonePlan } from "../src/server/phonePlan";

const row = { entry:"e", id:"v", owner:"a", enabled:false, shared:false, bytes:501,
  key:"hidden", start:0.53, end:2.4, muted:true, date:"2026-01-01", created:new Date(0) };

test("phone mash needs both uploader and project consent for other members", () => {
  for(const shared of [true,false]) for(const enabled of [true,false]){
    assert.equal(!!phonePlan([{...row, shared, enabled}],["e"],"b"),shared && enabled);
  }
  assert.deepEqual(phonePlan([row],["e"],"a"),[{ entry:"e",id:"v",own:true,bytes:501,from:530,to:2400,muted:true }]);
});

test("phone mash keeps distinct project trims and rejects missing, duplicate or invalid cuts", () => {
  const later = {...row, entry:"f", start:1, date:"2026-02-01"};
  assert.deepEqual(phonePlan([later,row],["f","e"],"a")?.map(c=>c.from),[530,1000]);
  assert.equal(phonePlan([row],["e","f"],"a"),null);
  assert.equal(phonePlan([row,row],["e","e"],"a"),null);
  for(const bad of [{start:3},{end:NaN},{key:null},{bytes:0}]){
    assert.equal(phonePlan([{...row,...bad}],["e"],"a"),null);
  }
});
