"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
type Promo = {id:string;code:string;percent:number;maxUses:number;usedCount:number;expiresAt:string};
async function request<T>(method:"GET"|"POST",body?:object):Promise<T>{const r=await fetch("/api/admin/discount-promos",{method,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});const data=await r.json();if(!r.ok)throw new Error(data?.error?.message??"Ошибка запроса");return data as T;}
export function AdminPromos(){
 const qc=useQueryClient(),[code,setCode]=useState(""),[percent,setPercent]=useState("10"),[hours,setHours]=useState("24"),[uses,setUses]=useState("100");
 const list=useQuery({queryKey:["admin-discount-promos"],queryFn:()=>request<{promos:Promo[]}>("GET"),retry:false});
 const create=useMutation({mutationFn:()=>request("POST",{code,percent:Number(percent),hours:Number(hours),maxUses:Number(uses)}),onSuccess:async()=>{setCode("");await qc.invalidateQueries({queryKey:["admin-discount-promos"]})}});
 return <section className="account-card"><h2>Промокоды на скидку</h2><p>Демо: скидка на все тарифы. Время отсчитывается с создания кода, а не с активации. Один пользователь может активировать код один раз; скидки не складываются.</p>
 <label className="field-label">Промокод<input value={code} maxLength={40} onChange={e=>setCode(e.target.value)} placeholder="SALE10" autoComplete="off" /></label>
 <label className="field-label">Скидка, %<input type="number" min="1" max="99" value={percent} onChange={e=>setPercent(e.target.value)} /></label>
 <label className="field-label">Срок после создания, часов<input type="number" min="1" max="8760" value={hours} onChange={e=>setHours(e.target.value)} /></label>
 <label className="field-label">Количество активаций<input type="number" min="1" max="1000000" value={uses} onChange={e=>setUses(e.target.value)} /></label>
 <button className="button button-primary full-width" disabled={!code||create.isPending} onClick={()=>create.mutate()}>Создать промокод</button>{create.isError && <p className="inline-error" role="alert">{create.error.message}</p>}{create.isSuccess && <p className="success-text">Промокод создан.</p>}
 <h3>Созданные промокоды</h3>{list.isLoading && <p>Загрузка…</p>}{list.isError && <p className="inline-error" role="alert">{list.error.message}</p>}{list.data?.promos.length===0 && <p>Промокодов пока нет.</p>}{list.data?.promos.map(p=><div className="account-row" key={p.id}><div><strong>{p.code} · −{p.percent}%</strong><small>До {new Date(p.expiresAt).toLocaleString("ru-RU")}</small></div><b>{p.usedCount}/{p.maxUses}</b></div>)}
 </section>;
}
