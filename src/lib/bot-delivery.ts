import { pool } from "@/db";
import { getBotToken, miniAppUrl, telegramApi } from "@/lib/telegram";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { hasNewerSpin } from "@/lib/bot-audience";

type Delivery = {id:string;telegram_id:string;kind:"roulette"|"broadcast";spin_id:string|null;broadcast_id:string|null};
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
/** One shared PostgreSQL advisory lock caps aggregate sending across workers.
 * A process crash or ambiguous network failure is NOT automatically resent:
 * delivery is marked sending/failed rather than risking duplicate ads. */
export async function processNextBotDelivery():Promise<boolean> {
  const token=getBotToken();if(!token)return false;
  const client=await pool.connect();let locked=false;
  try {
    const lock=await client.query<{locked:boolean}>("select pg_try_advisory_lock(938461025) as locked");
    if(!lock.rows[0].locked)return false;locked=true;
    const claim=await client.query<Delivery>(`UPDATE bot_deliveries SET status='sending'
      WHERE id=(SELECT id FROM bot_deliveries WHERE status='pending' AND available_at<=now() ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id,telegram_id,kind,spin_id,broadcast_id`);
    const delivery=claim.rows[0];if(!delivery)return false;
    try {
      const query=await client.query<{ads_enabled:boolean;reminders_enabled:boolean;blocked:boolean;promos:boolean|null}>(`SELECT b.ads_enabled,b.reminders_enabled,b.blocked,(u.notification_settings->>'promos')::boolean AS promos FROM bot_chats b LEFT JOIN users u ON u.telegram_id=b.telegram_id WHERE b.telegram_id=$1`,[delivery.telegram_id]);
      const chat=query.rows[0];
      const skip=!chat || chat.blocked || (delivery.kind==='broadcast' && (!chat.ads_enabled || chat.promos===false)) || (delivery.kind==='roulette' && (!isDemoAuthEnabled() || !isDemoGatewayEnabled() || !chat.reminders_enabled || !delivery.spin_id || await hasNewerSpin(delivery.telegram_id,delivery.spin_id)));
      if(skip){await client.query("UPDATE bot_deliveries SET status='skipped',finished_at=now() WHERE id=$1",[delivery.id]);return true;}
      let response;
      if(delivery.kind==='broadcast') {
        const source=await client.query<{source_chat_id:string;source_message_id:number}>("SELECT source_chat_id,source_message_id FROM bot_broadcasts WHERE id=$1",[delivery.broadcast_id]);
        if(!source.rows[0]) {await client.query("UPDATE bot_deliveries SET status='failed',last_error='source_missing',finished_at=now() WHERE id=$1",[delivery.id]);return true;}
        response=await telegramApi("copyMessage",{chat_id:delivery.telegram_id,from_chat_id:source.rows[0].source_chat_id,message_id:source.rows[0].source_message_id},token);
      } else {
        const url=miniAppUrl();
        response=await telegramApi("sendMessage",{chat_id:delivery.telegram_id,text:"🎰 Доступна бесплатная демо-прокрутка рулетки! Откройте мини-апп, чтобы испытать удачу.",...(url?{reply_markup:{inline_keyboard:[[{text:"Открыть мини-апп",web_app:{url}}]]}}:{})},token);
      }
      if(response.ok) await client.query("UPDATE bot_deliveries SET status='sent',finished_at=now() WHERE id=$1",[delivery.id]);
      else if(response.errorCode===429) await client.query("UPDATE bot_deliveries SET status='pending',available_at=now()+($2 * interval '1 second'),last_error='rate_limited' WHERE id=$1",[delivery.id,Math.min(Math.max(response.retryAfterSeconds??30,1),86400)]);
      else {
        await client.query("UPDATE bot_deliveries SET status='failed',last_error=$2,finished_at=now() WHERE id=$1",[delivery.id,`telegram_${response.errorCode}`]);
        if(response.errorCode===403)await client.query("UPDATE bot_chats SET blocked=true,updated_at=now() WHERE telegram_id=$1",[delivery.telegram_id]);
      }
    } catch {await client.query("UPDATE bot_deliveries SET status='failed',last_error='delivery_error',finished_at=now() WHERE id=$1",[delivery.id]);}
    return true;
  } finally {
    if(locked){await wait(250);await client.query("select pg_advisory_unlock(938461025)").catch(()=>{});}
    client.release();
  }
}
