import test from "node:test";
import assert from "node:assert/strict";
import { ROULETTE_PRIZES, TOTAL_WEIGHT, prizeForTicket, discountPrice } from "../src/lib/roulette-prizes";

test("roulette weights cover the requested prizes without hidden outcomes", () => {
  assert.equal(ROULETTE_PRIZES.reduce((n,p)=>n+p.weight,0),TOTAL_WEIGHT);
  assert.deepEqual(ROULETTE_PRIZES.filter(p=>p.kind === "discount").map(p=>p.value),[1,3,5,10,15,20]);
  assert.deepEqual(ROULETTE_PRIZES.filter(p=>p.kind === "cash").map(p=>p.value),[1,2,3,4,5,10,15,20,50,100]);
  let ticket=0; for (const prize of ROULETTE_PRIZES) {assert.equal(prizeForTicket(ticket),prize); assert.equal(prizeForTicket(ticket+prize.weight-1),prize);ticket+=prize.weight;}
  assert.throws(()=>prizeForTicket(TOTAL_WEIGHT));
});
test("discount uses integer kopecks and rounds final price down",()=>{
  assert.equal(discountPrice(29900,15),25415);
  assert.equal(discountPrice(101,3),97);
});
