"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatKopecks } from "@/lib/money";
import { LoadingScreen } from "@/components/loading-video";

type Balance = {amountKopecks:number;transactions:{id:string;description:string;amountKopecks:number;createdAt:string;status:string}[]};
type Settings = {expiryReminder:boolean;expiryDays:number;trafficWarning:boolean;trafficPercent:number;lowBalance:boolean;news:boolean;promos:boolean};
type Profile = {telegramId:string|null;username:string|null;displayName:string;email:string|null;createdAt:string;notificationSettings:Settings};
type Referrals = {code:string;botUrl:string|null;appUrl:string|null;referrals:{id:string;displayName:string;createdAt:string}[];totalKopecks:number;partnerStatus:string|null};
async function api<T>(url:string, init?:RequestInit): Promise<T> {
 const res=await fetch(url,{credentials:"same-origin",cache:"no-store",...init,headers:{"Content-Type":"application/json",...init?.headers}});
 const data=await res.json(); if(!res.ok) throw new Error(data?.error?.message ?? "Ошибка запроса"); return data as T;
}
const date = (v:string) => new Date(v).toLocaleDateString("ru-RU");
function Load({error}: {error:unknown}) {return error ? <p className="inline-error" role="alert">{error instanceof Error ? error.message : "Ошибка загрузки"}</p> : <LoadingScreen label="Загружаем данные…" />;}

export function BalanceTab({enabled, demo, platega}: {enabled:boolean;demo:boolean;platega:boolean}) {
 const qc=useQueryClient(); const [amount,setAmount]=useState("300"); const [provider,setProvider]=useState("platega"); const [code,setCode]=useState(""); const topupKey=useRef<string | null>(null);
 const [activePayment,setActivePayment]=useState<{transactionId:string;redirect:string|null}|null>(null);
 const [payNote,setPayNote]=useState<{kind:"ok"|"err";text:string}|null>(null);
 const [emailDraft,setEmailDraft]=useState("");
 const query=useQuery({queryKey:["balance"],queryFn:()=>api<Balance>("/api/balance"),enabled});
 const profile=useQuery({queryKey:["profile"],queryFn:()=>api<{profile:Profile}>("/api/profile"),enabled});
 const email=profile.data?.profile.email ?? null;
 const topup=useMutation({mutationFn:()=>api<{pending:boolean;duplicate:boolean;redirect:string|null;transactionId:string}>("/api/balance/topup",{method:"POST",headers:{"Idempotency-Key":topupKey.current ??= crypto.randomUUID()},body:JSON.stringify({amountKopecks:Number(amount)*100,provider})}),onSuccess:(result)=>{
   if(!result.redirect){ setPayNote({kind:"err",text:"Платёж уже обработан; обновите баланс."}); return qc.invalidateQueries({queryKey:["balance"]}); }
   setActivePayment({transactionId:result.transactionId,redirect:result.redirect});
   window.open(result.redirect,"_blank","noopener,noreferrer");
   setPayNote({kind:"ok",text:"Переходим к оплате… Оставьте это окно открытым."});
 },onError:(err)=>setPayNote({kind:"err",text:err instanceof Error ? err.message : "Ошибка платежа"})});
 // Poll the provider status while the payment is in flight; the server also
 // consumes the webhook, so polling is only a safety net for missed callbacks.
 useEffect(()=>{
   if(!activePayment) return;
   let cancelled=false;
   const tick=async()=>{
    try{
      const res=await api<{status:string}>(`/api/payments/${activePayment.transactionId}`);
       if(cancelled) return;
       if(res.status==="confirmed"){
         setPayNote({kind:"ok",text:"Платёж подтверждён, баланс пополнен."});
         setActivePayment(null);
         qc.invalidateQueries({queryKey:["balance"]});
         return;
       }
       if(res.status==="canceled"||res.status==="chargebacked"){
         setPayNote({kind:"err",text:`Платёж завершён со статусом: ${res.status}. Баланс не пополнен.`});
         setActivePayment(null);
         return;
       }
       if(res.status==="amount_mismatch"){
         setPayNote({kind:"err",text:"Сумма не совпала с платёжом: баланс не пополнен."});
         setActivePayment(null);
         return;
       }
     }catch{ /* transient failure: keep polling */ }
     window.setTimeout(tick,4000);
   };
   window.setTimeout(tick,2500);
   return ()=>{cancelled=true;};
 },[activePayment,qc]);
 const promo=useMutation({mutationFn:()=>api<{kind?:string;discount?:{percent:number;expiresAt:string}}>("/api/balance/promo",{method:"POST",body:JSON.stringify({code})}),onSuccess:async()=>{await Promise.all([qc.invalidateQueries({queryKey:["balance"]}),qc.invalidateQueries({queryKey:["plans"]})])}});
 const saveEmail=useMutation({mutationFn:(next:string)=>api<{profile:Profile}>("/api/profile",{method:"PUT",body:JSON.stringify({email:next})}),onSuccess:()=>{qc.invalidateQueries({queryKey:["profile"]});qc.invalidateQueries({queryKey:["balance"]})}});
 return <section className="view-content"><div className="page-heading"><p className="eyebrow">КОШЕЛЁК</p><h1>Баланс</h1><p>Средства для оплаты подписки</p></div>
 {!enabled ? <p className="inline-notice">Для доступа войдите в приложение.</p> : !query.data ? <Load error={query.error}/> : <>
 <div className="account-card balance-hero"><span>Доступно на балансе</span><strong>{formatKopecks(query.data.amountKopecks,{alwaysCents:true})}</strong><small>{platega ? "Реальные деньги: пополнение платежами Platega" : "Демо-средства, не настоящие деньги"}</small></div>
 <section className="account-card"><h2>Пополнить баланс</h2>
 {platega ? <>
 <p>Платежи Platega: СБП (НСПК) — 7%, криптоплатежи — 5%. Лимит провайдера: 10 000 ₽ за операцию.</p>
 <label className="field-label">Сумма, ₽<input type="number" min="100" max="10000" step="1" value={amount} onChange={e=>{topupKey.current=null;setAmount(e.target.value)}}/></label>
 <label className="field-label">Платёжная система<select value={provider} onChange={e=>{topupKey.current=null;setProvider(e.target.value)}}><option value="platega">Platega</option><option value="rolly">Rolly Pay · демо</option></select></label>
 <label className="field-label">Email для оплаты<input type="email" value={emailDraft} onChange={e=>setEmailDraft(e.target.value)} placeholder={email ?? "you@example.com"}/></label>
 <button className="button button-secondary full-width" disabled={saveEmail.isPending || !emailDraft} onClick={()=>saveEmail.mutate(emailDraft)}>{email ? "Email уже указан" : "Указать email"}</button>
 {!email && <p className="inline-notice">Для реальной оплаты обязателен email: его передают платежному провайдеру. Укажите адрес выше.</p>}
 <button className="button button-primary full-width" disabled={!email || topup.isPending || provider!=="platega" || !amount} onClick={()=>topup.mutate()}>{topup.isPending ? <><span className="spinner" />Создаём платёж…</> : "Перейти к оплате"}</button>
 </> : <>
 <p>Platega пока не подключён: пополнение зачисляется на демо-баланс.</p>
 <label className="field-label">Сумма, ₽<input type="number" min="100" max="100000" step="1" value={amount} onChange={e=>{topupKey.current=null;setAmount(e.target.value)}}/></label>
 <label className="field-label">Платёжная система<select value={provider} onChange={e=>{topupKey.current=null;setProvider(e.target.value)}}><option value="platega">Platega · демо</option><option value="rolly">Rolly Pay · демо</option></select></label>
 <button className="button button-primary full-width" disabled={!demo || topup.isPending} onClick={()=>topup.mutate()}>Демо-пополнение</button>{topup.isSuccess && <p className="success-text">Демо-баланс пополнен.</p>}{topup.isError && <p className="inline-error">{topup.error.message}</p>}{!demo && <p>Демо-пополнение отключено в production.</p>}
 </>}
 {payNote && <p className={payNote.kind==="ok" ? "success-text" : "inline-error"} role="status">{payNote.text}</p>}
 </section>
 <section className="account-card"><h2>Промокод</h2><p>Демо-код: WELCOME100</p><label className="field-label">Промокод<input value={code} onChange={e=>setCode(e.target.value)} placeholder="Введите код"/></label><button className="button button-secondary full-width" disabled={!demo || promo.isPending || !code} onClick={()=>promo.mutate()}>Применить</button>{promo.isSuccess && <p className="success-text">{promo.data.kind === "discount" ? `Промокод на скидку ${promo.data.discount?.percent}% активирован до ${new Date(promo.data.discount!.expiresAt).toLocaleString("ru-RU")}. Применяется самая большая из действующих скидок.` : "Промокод применён."}</p>}{promo.isError && <p className="inline-error">{promo.error.message}</p>}</section>
 <section className="account-card"><h2>История операций</h2>{query.data.transactions.length ? query.data.transactions.map(t=><div className="account-row" key={t.id}><div><strong>{t.description}</strong><small>{date(t.createdAt)} · {t.status === "succeeded" ? "Выполнено" : t.status}</small></div><b>{t.amountKopecks>0?"+":""}{formatKopecks(t.amountKopecks)}</b></div>) : <p>Операций пока нет.</p>}</section>
 <section className="account-card"><h2>Сохранённые карты</h2><p>Привязка карт и автоплатежи не подключены. Данные карт здесь не хранятся.</p></section></>}</section>;
}

export function ReferralsTab({enabled}: {enabled:boolean}) {
 const qc=useQueryClient();const [show,setShow]=useState(false);const [description,setDescription]=useState(""); const [channel,setChannel]=useState(""); const [copyMessage,setCopyMessage]=useState("");
 const copy = async (link:string) => { try { await navigator.clipboard.writeText(link); setCopyMessage("Ссылка скопирована."); } catch { setCopyMessage("Не удалось скопировать. Выделите ссылку вручную."); } };
 const q=useQuery({queryKey:["referrals"],queryFn:()=>api<Referrals>("/api/referrals"),enabled});
 const apply=useMutation({mutationFn:()=>api("/api/referrals/partner",{method:"POST",body:JSON.stringify({description,channel})}),onSuccess:()=>qc.invalidateQueries({queryKey:["referrals"]})});
 return <section className="view-content"><div className="page-heading"><p className="eyebrow">ПРИГЛАШАЙТЕ ДРУЗЕЙ</p><h1>Реферальная программа</h1><p>Делитесь ссылкой и получайте демо-начисления.</p></div>{!enabled ? <p className="inline-notice">Для доступа войдите в приложение.</p> : !q.data ? <Load error={q.error}/> : <>
 <div className="account-grid"><div className="account-card"><small>Приглашено</small><strong className="metric">{q.data.referrals.length}</strong></div><div className="account-card"><small>Начислено</small><strong className="metric">{formatKopecks(q.data.totalKopecks)}</strong></div></div>
 <section className="account-card"><h2>Ваша ссылка</h2>{q.data.botUrl ? <><input readOnly value={q.data.botUrl} aria-label="Реферальная ссылка"/><button className="button button-secondary full-width" onClick={()=>void copy(q.data!.botUrl!)}>Скопировать ссылку</button></> : <p>Ссылка появится после настройки TELEGRAM_BOT_USERNAME на сервере.</p>}{q.data.appUrl ? <><p>Ссылка на мини-апп</p><input readOnly value={q.data.appUrl} aria-label="Ссылка на мини-апп"/><button className="button button-secondary full-width" onClick={()=>void copy(q.data!.appUrl!)}>Скопировать ссылку на мини-апп</button></> : <p>Прямая ссылка на мини-апп появится после настройки TELEGRAM_MINI_APP_SHORT_NAME.</p>}{copyMessage && <p role="status">{copyMessage}</p>}<p>Код: <strong>{q.data.code}</strong></p></section>
 <section className="account-card"><h2>Как это работает</h2><p>Новый пользователь переходит по ссылке в бота и открывает мини-апп. За каждое его демо-пополнение от 100 ₽ вы получаете 25% на демо-баланс. Начисления не являются реальными деньгами.</p></section>
 <section className="account-card"><h2>Приглашённые</h2>{q.data.referrals.length ? q.data.referrals.map(r=><div key={r.id} className="account-row"><strong>{r.displayName}</strong><small>{date(r.createdAt)}</small></div>) : <p>Пока никто не приглашён.</p>}</section>
 <section className="account-card"><h2>Партнёрство</h2>{q.data.partnerStatus || apply.isSuccess ? <p>Заявка отправлена на рассмотрение.</p> : <>{!show ? <button className="button button-secondary full-width" onClick={()=>setShow(true)}>Стать партнёром</button> : <><label className="field-label">Канал или сайт<input value={channel} maxLength={300} onChange={e=>setChannel(e.target.value)}/></label><label className="field-label">Расскажите о себе и аудитории<textarea value={description} maxLength={2000} onChange={e=>setDescription(e.target.value)}/></label><button className="button button-primary full-width" disabled={apply.isPending} onClick={()=>apply.mutate()}>Отправить заявку</button>{apply.isError && <p className="inline-error">{apply.error.message}</p>}</>}</>}</section></>}</section>;
}
const settingLabels: [keyof Settings,string][]=[["expiryReminder","Напоминание об окончании"],["trafficWarning","Предупреждение о трафике"],["lowBalance","Низкий баланс"],["news","Новости"],["promos","Акции и предложения"]];
export function ProfileTab({enabled,onSupport,onInfo,onAdmin}: {enabled:boolean;onSupport:()=>void;onInfo:()=>void;onAdmin?:()=>void}) {
 const qc=useQueryClient();const [email,setEmail]=useState("");
 const q=useQuery({queryKey:["profile"],queryFn:()=>api<{profile:Profile;notificationCapabilities?:Partial<Record<keyof Settings,boolean>>}>("/api/profile"),enabled});
 const save=useMutation({mutationFn:(data:object)=>api("/api/profile",{method:"PUT",body:JSON.stringify(data)}),onSuccess:()=>qc.invalidateQueries({queryKey:["profile"]})});
 const p=q.data?.profile;
 const capabilities: Partial<Record<keyof Settings,boolean>>=q.data?.notificationCapabilities ?? {promos:true};
 return <section className="view-content"><div className="page-heading"><p className="eyebrow">ЛИЧНЫЙ КАБИНЕТ</p><h1>Профиль</h1><p>Ваши данные и настройки</p></div>{!enabled ? <p className="inline-notice">Для доступа войдите в приложение.</p> : !p ? <Load error={q.error}/> : <>
 <section className="account-card"><h2>Аккаунт</h2><div className="account-row"><span>Имя</span><strong>{p.displayName}</strong></div><div className="account-row"><span>Telegram ID</span><strong>{p.telegramId ?? "Демо"}</strong></div><div className="account-row"><span>Username</span><strong>{p.username ? `@${p.username}` : "Не указан"}</strong></div><div className="account-row"><span>Регистрация</span><strong>{date(p.createdAt)}</strong></div><p>Telegram — {p.telegramId ? "подключён" : "не подключён"}.</p></section>
 <section className="account-card"><h2>Email</h2><p>Текущий: {p.email ?? "не указан"}. Адрес сохраняется без подтверждения; отправка писем не настроена.</p><label className="field-label">Адрес электронной почты<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com"/></label><button className="button button-secondary full-width" disabled={save.isPending || !email} onClick={()=>save.mutate({email})}>Сохранить email</button>{p.email && <button className="text-action" onClick={()=>save.mutate({email:null})}>Удалить email</button>}</section>
 <section className="account-card"><h2>Уведомления</h2><p>{capabilities.expiryReminder ? "Уведомления отправляются в чат бота. Напоминания о подписке и балансе работают только для демо и при включённом боте. Трафик и новости пока не подключены." : "Настройка «Акции и предложения» управляет рекламными сообщениями бота. Остальные параметры пока не подключены."}</p>{settingLabels.map(([key,label])=><label className="account-row" key={key}><span>{label}{!capabilities[key] ? " (пока недоступно)" : ""}</span><input type="checkbox" checked={Boolean(p.notificationSettings[key])} disabled={save.isPending || !capabilities[key]} onChange={e=>save.mutate({notificationSettings:{...p.notificationSettings,[key]:e.target.checked}})}/></label>)}<label className="field-label">За сколько дней напоминать<input type="number" min="1" max="30" disabled={!capabilities.expiryReminder} defaultValue={p.notificationSettings.expiryDays} onBlur={e=>{const n=Number(e.target.value);if(n>=1 && n<=30)save.mutate({notificationSettings:{...p.notificationSettings,expiryDays:n}})}}/></label><label className="field-label">Порог трафика, %<input type="number" min="1" max="100" disabled={!capabilities.trafficWarning} defaultValue={p.notificationSettings.trafficPercent} onBlur={e=>{const n=Number(e.target.value);if(n>=1 && n<=100)save.mutate({notificationSettings:{...p.notificationSettings,trafficPercent:n}})}}/></label>{save.isError && <p className="inline-error">{save.error.message}</p>}{save.isSuccess && <p className="success-text">Сохранено.</p>}</section></>}
 <section className="account-card"><button className="account-link" onClick={onSupport}>Поддержка <span>→</span></button><button className="account-link" onClick={onInfo}>Информация <span>→</span></button>{onAdmin && <button className="account-link" onClick={onAdmin}>Администрирование <span>→</span></button>}</section></section>;
}
const info: Record<string,string[]>={
 "FAQ":[
  "Simpsons VPN — сервис подписки: вы выбираете тариф, оформляете заказ, оплачиваете его и получаете доступ на срок тарифа.",
  "Оформление: раздел «Подписка» → «Выбрать» → подтверждение заказа → оплата. Заказ и его статус видны в разделе «Подписка».",
  "Платежи принимает Platega (СБП НСПК 7%, крипто 5%): пополнение баланса — реальные деньги. VPN-сеть не подключена: подписки после оплаты выдаются как демо-инструкция."
 ],
 "Правила":[
  "Подписочные тарифы (30, 60, 90 дней) рассчитаны на одно устройство; тариф «Навсегда» не ограничивает количество устройств.",
  "Объём трафика — безлимит. Доступные локации: Германия, Нидерланды, Финляндия, Россия.",
  "Срок действия указан в карточке тарифа. После подтверждения оплаты подписки доступ выдаётся автоматически; тариф «Навсегда» выдаётся вручную после подтверждения оплаты."
 ],
 "Конфиденциальность":[
  "Для работы сервиса используются: Telegram ID, имя и username профиля, история заказов и настройки уведомлений; email — только если вы его указали.",
  "Данные применяются для авторизации, выдачи доступа и уведомлений о состоянии подписки.",
  "Полный перечень данных, целей и сроков хранения — в документе по ссылке."
 ],
 "Оферта":[
  "Пользовательское соглашение описывает условия предоставления услуг, оплаты, продления и расторжения, а также ответственность сторон.",
  "Перед оформлением заказа ознакомьтесь с полным текстом по ссылке."
 ],
 "Статусы":[
  "Заказ: «Ожидает оплаты» — создан, но не оплачен; «Готовим доступ» — оплата подтверждена, выполняется выдача; «Оформлен» — доступ активен.",
  "«Ожидает ручной обработки» — оплата прошла, заказ обрабатывается администратором (тариф «Навсегда»); «Оплата записана · нужен повтор» — сбой выдачи, доступ можно повторить.",
  "Подписка: «Активна» — действует до указанной даты; «Истекла» — срок закончился; «Требует внимания» — выдача не завершена: повторите выдачу или обратитесь в поддержку."
 ],
 "Автоплатежи":[
  "Автопродление и сохранение карт не подключены: карты в сервисе не хранятся.",
  "По окончании срока подписку нужно продлить вручную новым заказом."
 ],
 "Возврат":[
  "Платежи принимаются через Platega: пополнения — реальные. Сроки и порядок возврата определяются пользовательским соглашением и платёжным провайдером.",
  "Порядок оплаты и возврата при подключённых платежах регулируется пользовательским соглашением; по вопросам возврата напишите в поддержку и укажите номер заказа."
 ],
 "Контакты":[
  "Поддержка по электронной почте — адрес ниже.",
  "Документы доступны в разделе «Поддержка» главного меню и командой /docs в боте."
 ]
};
export function InfoTab({onBack,privacyUrl,termsUrl,supportEmail}:{onBack:()=>void;privacyUrl?:string;termsUrl?:string;supportEmail?:string|null}) {const [tab,setTab]=useState("FAQ");return <section className="view-content"><button className="back-link" onClick={onBack}>← Профиль</button><div className="page-heading"><p className="eyebrow">ПОМОЩЬ И ДОКУМЕНТЫ</p><h1>Информация</h1></div><div className="info-tabs">{Object.keys(info).map(k=><button key={k} className={k===tab?"selected":""} onClick={()=>setTab(k)}>{k}</button>)}</div><section className="account-card"><h2>{tab}</h2>{info[tab].map((t,i)=><p key={i}>{t}</p>)}{tab==="Конфиденциальность"&&privacyUrl&&<p><a href={privacyUrl} target="_blank" rel="noreferrer">Открыть политику ↗</a></p>}{tab==="Оферта"&&termsUrl&&<p><a href={termsUrl} target="_blank" rel="noreferrer">Открыть соглашение ↗</a></p>}{tab==="Контакты"&&supportEmail&&<p><a href={`mailto:${supportEmail}`}>{supportEmail}</a></p>}</section></section>}
