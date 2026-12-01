import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "pg";
import path from "node:path";
const dbUrl=process.env.NIGHTLINK_TEST_BOT_COMMANDS_DATABASE_URL;
const exec=promisify(execFile);
test("private admin confirmation queues copied media and denies other users",{skip:!dbUrl,timeout:25000},async()=>{
 const db=new Client({connectionString:dbUrl});await db.connect();const n=String(parseInt(randomUUID().replaceAll('-','').slice(0,9),16));const admin=`11${n}`,other=`22${n}`;
 try {
  const {stdout}=await exec(path.join(process.cwd(),'node_modules/.bin/tsx'),['scripts/bot.ts'],{timeout:20000,env:{...process.env,DATABASE_URL:dbUrl!,TELEGRAM_BOT_TOKEN:'123456789:TESTtoken_ABCDEFGHIJ',ADMIN_TELEGRAM_IDS:admin,TEST_ADMIN_ID:admin,TEST_OTHER_ID:other,NODE_OPTIONS:`--require=${path.join(process.cwd(),'tests/fixtures/mock-telegram-bot.cjs')}`}});
  assert.match(stdout,/Команда недоступна/);assert.match(stdout,/Сообщение сохранено как черновик/);assert.match(stdout,/Рассылка поставлена в очередь/);assert.match(stdout,/Рекламные сообщения отключены/);
  const broadcasts=(await db.query('select * from bot_broadcasts where admin_telegram_id=$1',[admin])).rows;assert.equal(broadcasts.length,1);assert.equal(broadcasts[0].source_message_id,4);
  const jobs=(await db.query('select telegram_id,kind from bot_deliveries where broadcast_id=$1',[broadcasts[0].id])).rows;assert.equal(jobs.length,2);assert.ok(jobs.some(x=>x.telegram_id===other));
  assert.equal((await db.query('select ads_enabled from bot_chats where telegram_id=$1',[other])).rows[0].ads_enabled,false);
 } finally {await db.query('delete from bot_broadcasts where admin_telegram_id=$1',[admin]);await db.query('delete from bot_broadcast_drafts where admin_telegram_id=$1',[admin]);await db.query('delete from bot_chats where telegram_id=any($1::text[])',[[admin,other]]);await db.end();}
});
