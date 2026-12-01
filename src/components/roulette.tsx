"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadingScreen } from "@/components/loading-video";

type Prize = {kind:"empty"|"cash"|"discount";value:number;weight:number};
type RouletteData = {last:{kind:Prize["kind"];value:number;createdAt:string}|null;nextAt:string|null;discount:{percent:number;expiresAt:string}|null;prizes:Prize[];demo:boolean};
async function request<T>(method: "GET"|"POST"): Promise<T> {
  const r=await fetch("/api/roulette",{method,credentials:"same-origin",cache:"no-store",...(method === "POST" ? {headers:{"Content-Type":"application/json"},body:"{}"} : {})});
  const payload=await r.json();
  if (!r.ok) throw new Error(payload?.error?.message ?? "Не удалось загрузить рулетку.");
  return payload as T;
}
function prizeLabel(p:Pick<Prize,"kind"|"value">) { return p.kind === "empty" ? "Пусто" : p.kind === "cash" ? `+${p.value} ₽` : `−${p.value}%`; }
function remaining(until:string|null,now:number) {
  if (!until || !now) return "";
  const seconds=Math.max(0,Math.ceil((new Date(until).getTime()-now)/1000));
  return `${String(Math.floor(seconds/3600)).padStart(2,"0")}:${String(Math.floor(seconds%3600/60)).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;
}
export function Roulette({onBack,enabled}:{onBack:()=>void;enabled:boolean}) {
  const queryClient=useQueryClient();
  const [now,setNow]=useState(0);
  const [spinning,setSpinning]=useState(false);
  const query=useQuery({queryKey:["roulette"],queryFn:()=>request<RouletteData>("GET"),enabled,retry:false,refetchOnMount:"always"});
  useEffect(()=>{const id=window.setInterval(()=>setNow(Date.now()),1000); return ()=>window.clearInterval(id)},[]);
  const mutation=useMutation({
    mutationFn:()=>request<{result:NonNullable<RouletteData["last"]>}&RouletteData>("POST"),
    onMutate:()=>setSpinning(true),
    onSuccess: async () => {await Promise.all([query.refetch(),queryClient.invalidateQueries({queryKey:["balance"]}),queryClient.invalidateQueries({queryKey:["plans"]})]);},
    onError:()=>{void query.refetch()},
    onSettled:()=>setSpinning(false),
  });
  const nextAt=query.data?.nextAt ?? null;
  const canSpin=!nextAt || (now>0 && new Date(nextAt).getTime()<=now);
  const discount=query.data?.discount && (now===0 || new Date(query.data.discount.expiresAt).getTime()>now) ? query.data.discount : null;
  return <section className="view-content roulette-view" aria-labelledby="roulette-title">
    <button className="back-link" onClick={onBack}><span aria-hidden="true">←</span> На главную</button>
    <div className="roulette-hero"><p className="eyebrow">SIMPSONS VPN · ДЕМО</p><h1 id="roulette-title">Ежедневная рулетка</h1><p>Одна бесплатная прокрутка каждые 24 часа</p></div>
    <div className="roulette-banner"><span aria-hidden="true">✦</span><div><strong>Призы для настроения</strong><p>Скидка действует 10 часов на все тарифы, деньги автоматически зачисляются на демо-баланс.</p></div></div>
    {query.isLoading && <LoadingScreen label="Загружаем рулетку…" />}
    {(!enabled || query.isError) && <div className="inline-error" role="alert">{enabled ? (query.error instanceof Error ? query.error.message : "Не удалось загрузить рулетку.") : "Рулетка доступна только в демо-режиме."} {enabled && <button className="text-action" onClick={()=>void query.refetch()}>Повторить</button>}</div>}
    {query.data && <>
      <div className={`roulette-stage ${spinning ? "roulette-spinning" : ""}`} aria-label="Результат последней прокрутки"><span className="roulette-pointer" aria-hidden="true">▼</span><div className="roulette-side" aria-hidden="true"><span>₽</span><strong>+3 ₽</strong></div><div className="roulette-result"><span className="roulette-result-icon" aria-hidden="true">{query.data.last?.kind === "cash" ? "₽" : query.data.last?.kind === "discount" ? "%" : "✦"}</span><strong>{query.data.last ? prizeLabel(query.data.last) : "Ваш приз"}</strong><small>{query.data.last ? "Последний результат" : "Узнайте, что выпадет"}</small></div><div className="roulette-side" aria-hidden="true"><span>%</span><strong>−5%</strong></div></div>
      <button className="button button-primary roulette-spin" disabled={!canSpin || mutation.isPending || !enabled} onClick={()=>mutation.mutate()}>{mutation.isPending ? "Прокручиваем…" : canSpin ? "Крутить бесплатно" : "Прокрутка уже использована"}</button>
      {mutation.isError && <p className="inline-error" role="alert">{mutation.error.message}</p>}
      {nextAt && !canSpin && <p className="roulette-countdown">Следующая прокрутка через <strong>{remaining(nextAt,now) || "—"}</strong></p>}
      {query.data.last && <div className="roulette-outcome" aria-live="polite"><strong>{prizeLabel(query.data.last)}</strong><p>{query.data.last.kind === "empty" ? "Сегодня без приза — возвращайтесь через 24 часа." : query.data.last.kind === "cash" ? "Демо-деньги уже на вашем балансе." : "Скидка применяется автоматически к тарифам на 10 часов."}</p></div>}
      {discount && <div className="roulette-active">Активная скидка <strong>−{discount.percent}%</strong> · осталось {remaining(discount.expiresAt,now) || "—"}</div>}
      <section className="roulette-prizes"><div className="section-heading"><div><p className="eyebrow">ЧЕСТНЫЕ ШАНСЫ</p><h2>Призы рулетки</h2></div><span className="spark-badge" aria-hidden="true">✦</span></div><div className="roulette-grid">{query.data.prizes.map(p=><div key={`${p.kind}-${p.value}`} className={`roulette-prize prize-${p.kind}`}><span className="roulette-prize-icon" aria-hidden="true">{p.kind === "cash" ? "₽" : p.kind === "discount" ? "%" : "∅"}</span><strong>{prizeLabel(p)}</strong><small>{(p.weight/1000).toLocaleString("ru-RU",{maximumFractionDigits:3})}%</small></div>)}</div></section>
      <p className="roulette-rules">Демо-рулетка: награды не являются реальными деньгами. Прокрутка доступна раз в 24 часа; скидки не суммируются — применяется самая большая из действующих.</p>
    </>}
  </section>;
}
