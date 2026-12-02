"use client";

import Image from "next/image";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Roulette } from "@/components/roulette";
import { LoadingScreen } from "@/components/loading-video";
import { AdminPanel } from "@/components/admin-panel";
import { BalanceTab, ReferralsTab, ProfileTab, InfoTab } from "@/components/account-tabs";
import { formatKopecks } from "@/lib/money";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  getServerTelegramEnv,
  readTelegramEnv,
  setTelegramSdkStatus,
  subscribeTelegramEnv,
} from "@/lib/telegram-webapp";

type Plan = { id: string; code: string; title: string; durationDays: number | null; priceKopecks: number; originalPriceKopecks: number; available?: number; manualFulfillment?: boolean; catalogOnly?: boolean; description?: string; devices?: string; traffic?: string; locations?: string; delivery?: string };
type HealthItem = { state: string; note: string };
type Subscription = {
  status: "none" | "provisioning" | "active" | "expired" | "support_required";
  plan: { title: string; durationDays: number } | null;
  startsAt: string | null;
  expiresAt: string | null;
  profileUrl: string | null;
  credentialState: string | null;
  health: { ingress: HealthItem; upstream: HealthItem };
  demo: boolean;
};
type Order = {
  id: string;
  reference: string;
  status: string;
  plan: { code: string; title: string; durationDays: number };
  priceKopecks: number;
  currency: string;
  createdAt?: string;
  paidAt?: string | null;
  completedAt?: string | null;
};
type MeResponse = {
  user: { displayName: string };
  subscription: Subscription;
  lastOrder: { id: string; reference: string; status: string } | null;
  retryOrder: { id: string; reference: string; status: string } | null;
};
type AppConfig = {
  environment: string;
  demoAuthEnabled: boolean;
  demoPaymentsEnabled: boolean;
  telegramAuthEnabled: boolean;
  miniAppUrl: string | null;
  liveConnectivity: boolean;
  supportTelegramUrl: string | null;
  supportEmail: string | null;
  privacyUrl: string;
  termsUrl: string;
  plategaEnabled: boolean;
  topupMinKopecks: number;
  topupMaxKopecks: number;
  reviewCode?: string | null;
  rouletteEnabled: boolean;
  demoScenariosEnabled: boolean;
  health: { ingress: HealthItem; upstream: HealthItem };
};
type DemoScenario = "success" | "cancelled" | "provisioning_failure" | "amount_mismatch";
type View = "tab" | "plans" | "checkout" | "result" | "roulette";
type Tab = "home" | "subscription" | "balance" | "referrals" | "profile" | "support" | "info" | "admin";

class ApiError extends Error {
  code: string;
  constructor(message: string, code = "request_failed") {
    super(message);
    this.code = code;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload && typeof payload === "object" && "error" in payload
      ? (payload as { error?: { message?: string; code?: string } }).error
      : undefined;
    throw new ApiError(error?.message ?? "Не удалось выполнить запрос.", error?.code ?? "request_failed");
  }
  return payload as T;
}

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow",
  }).format(new Date(value));
}

function healthLabel(state: string) {
  if (state === "healthy") return "Проверено";
  if (state === "degraded") return "Есть сбой";
  if (state === "unreachable") return "Недоступно";
  return "Не настроено";
}

function Icon({ name, size = 20 }: { name: "moon" | "home" | "link" | "help" | "arrow" | "shield" | "copy" | "check" | "spark" | "refresh" | "wallet" | "users" | "chat" | "user"; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const };
  switch (name) {
    case "moon": return <svg {...common}><path d="M20.4 15.4A8.8 8.8 0 0 1 8.6 3.6 8.9 8.9 0 1 0 20.4 15.4Z" /><path d="m16.8 4.2.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5.5-1.5Z" /></svg>;
    case "home": return <svg {...common}><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V10Z" /></svg>;
    case "link": return <svg {...common}><path d="M10 13.5a4.2 4.2 0 0 0 6.3.5l3-3a4.2 4.2 0 0 0-5.9-5.9l-1.7 1.7" /><path d="M14 10.5a4.2 4.2 0 0 0-6.3-.5l-3 3a4.2 4.2 0 0 0 5.9 5.9l1.7-1.7" /></svg>;
    case "help": return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 4.7 1.2c-.8 1.2-2.3 1.4-2.3 3.3M12 17.2h.01" /></svg>;
    case "arrow": return <svg {...common}><path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5" /></svg>;
    case "shield": return <svg {...common}><path d="M12 3 19 6v5.2c0 4.7-2.9 8-7 9.8-4.1-1.8-7-5.1-7-9.8V6l7-3Z" /><path d="m9 12 2 2 4-4" /></svg>;
    case "copy": return <svg {...common}><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2" /></svg>;
    case "check": return <svg {...common}><path d="m5 12 4 4L19 6" /></svg>;
    case "spark": return <svg {...common}><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" /></svg>;
    case "wallet": return <svg {...common}><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M3 9h18M6 3h12" /></svg>;
    case "users": return <svg {...common}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20v-1a6.5 6.5 0 0 1 13 0v1M16 5a3.5 3.5 0 0 1 0 7M17 14a6 6 0 0 1 4.5 5.8" /></svg>;
    case "chat": return <svg {...common}><path d="M20.5 11.5a8.5 8.5 0 0 1-12.6 7.4L3.5 20l1.1-4.3a8.5 8.5 0 1 1 15.9-4.2Z" /></svg>;
    case "user": return <svg {...common}><circle cx="12" cy="8" r="3.5" /><path d="M5 20v-1a7 7 0 0 1 14 0v1" /></svg>;
    case "refresh": return <svg {...common}><path d="M20 7v5h-5" /><path d="M4.6 9A8 8 0 0 1 18.2 6L20 8M4 17v-5h5" /><path d="M19.4 15A8 8 0 0 1 5.8 18L4 16" /></svg>;
  }
}

function StatusPill({ status }: { status: Subscription["status"] }) {
  const label = status === "active" ? "Оформлена · демо"
    : status === "provisioning" ? "Готовим доступ"
      : status === "expired" ? "Срок завершён"
        : status === "support_required" ? "Нужна помощь"
          : "Пока без подписки";
  const tone = status === "active" ? "pill-active" : status === "provisioning" ? "pill-progress" : status === "support_required" ? "pill-warn" : "pill-neutral";
  return <span className={`status-pill ${tone}`}><span className="status-dot" />{label}</span>;
}

export default function HomePage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<Tab>("home");
  const [view, setView] = useState<View>("tab");
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);
  const [scenario, setScenario] = useState<DemoScenario>("success");
  const [completedOrder, setCompletedOrder] = useState<Order | null>(null);
  const [toast, setToast] = useState("");
  const [copying, setCopying] = useState(false);
  const tgEnv = useSyncExternalStore(subscribeTelegramEnv, readTelegramEnv, getServerTelegramEnv);
  const inTelegram = tgEnv.ready && tgEnv.initData.length > 0;


  const configQuery = useQuery({
    queryKey: ["app-config"],
    queryFn: () => api<AppConfig>("/api/config"),
  });
  const sessionQuery = useQuery({
    queryKey: ["session", inTelegram ? "telegram" : "demo"],
    queryFn: async () => {
      const session = inTelegram
        ? await api<{ user: { displayName: string }; demo: boolean }>("/api/auth/telegram", {
            method: "POST",
            body: JSON.stringify({ initData: tgEnv.initData }),
          })
        : await api<{ user: { displayName: string }; demo: boolean }>("/api/demo/session", {
            method: "POST",
            body: "{}",
          });
      // A successful login response alone does not prove the browser accepted
      // the HttpOnly cookie, especially inside a cross-site preview iframe.
      try {
        await api<MeResponse>("/api/me");
      } catch (error) {
        if (error instanceof ApiError && error.code === "authentication_required") {
          throw new ApiError("Браузер не сохранил сессию. Откройте приложение в отдельном окне или разрешите cookies и повторите вход.", "session_cookie_blocked");
        }
        throw error;
      }
      return session;
    },
    enabled:
      tgEnv.ready &&
      configQuery.data !== undefined &&
      (inTelegram ? configQuery.data.telegramAuthEnabled === true : configQuery.data.demoAuthEnabled === true),
    retry: 0,
    staleTime: 10 * 60_000,
  });
  // The Python test server grants remote demo controls only after Telegram
  // authentication confirms the owner. Refresh config when the session arrives.
  useEffect(() => {
    if (sessionQuery.isSuccess) void queryClient.invalidateQueries({ queryKey: ["app-config"] });
  }, [sessionQuery.isSuccess, queryClient]);
  const plansQuery = useQuery({
    queryKey: ["plans"],
    queryFn: () => api<{ currency: string; plans: Plan[]; discount: {percent:number;expiresAt:string}|null }>("/api/plans"),
    refetchInterval: view === "plans" ? 10_000 : false,
    refetchOnMount: "always",
  });
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => api<MeResponse>("/api/me"),
    enabled: sessionQuery.isSuccess,
    refetchInterval: view === "tab" && activeTab === "subscription" ? 8_000 : false,
  });

  const adminAccess = useQuery({ queryKey:["admin-access"], queryFn:() => api<{admin:boolean}>("/api/admin/access"), enabled: sessionQuery.isSuccess, retry:false });

  const homeBalance = useQuery({ queryKey: ["balance"], queryFn: () => api<{amountKopecks: number; transactions: unknown[]}>("/api/balance"), enabled: sessionQuery.isSuccess });
  const homeReferrals = useQuery({ queryKey: ["referrals"], queryFn: () => api<{referrals: unknown[]}>("/api/referrals"), enabled: sessionQuery.isSuccess });

  const [payNote,setPayNote]=useState("");
  const [plategaPayId,setPlategaPayId]=useState<string|null>(null);
  const profileQuery=useQuery({queryKey:["profile"],queryFn:()=>api<{profile:{email:string|null}}>("/api/profile"),enabled:sessionQuery.isSuccess});
  const checkoutEmail=profileQuery.data?.profile.email ?? null;
  useEffect(()=>{
    if(!plategaPayId) return;
    let cancelled=false;
    const tick=async()=>{
      try{
        const res=await api<{status:string}>(`/api/payments/${plategaPayId}`);
        if(cancelled) return;
        if(res.status==="confirmed"||res.status==="canceled"||res.status==="chargebacked"||res.status==="amount_mismatch"){
          setPlategaPayId(null);
          await Promise.all([
            queryClient.invalidateQueries({queryKey:["me"]}),
            queryClient.invalidateQueries({queryKey:["balance"]}),
            queryClient.invalidateQueries({queryKey:["orders"]}),
          ]);
          if(res.status==="confirmed"){ setPayNote("Платёж подтверждён, заказ обрабатывается."); setView("result"); }
          else setPayNote(`Платёж завершён со статусом: ${res.status}.`);
          return;
        }
      }catch{ /* keep polling */ }
      window.setTimeout(tick,4000);
    };
    window.setTimeout(tick,2500);
    return ()=>{cancelled=true;};
  },[plategaPayId,queryClient,setView]);

  const createOrderMutation = useMutation({
    mutationFn: (plan: Plan) => api<{ order: Order }>("/api/orders", {
      method: "POST",
      headers: { "Idempotency-Key": window.crypto.randomUUID() },
      body: JSON.stringify({ planCode: plan.code }),
    }),
    onSuccess: (result) => {
      setCompletedOrder(result.order);
      setView("checkout");
    },
  });

  const paymentMutation = useMutation({
    mutationFn: ({ orderId, selectedScenario }: { orderId: string; selectedScenario: DemoScenario }) =>
      api<{ order: Order; provisioning: { status: string; lastError: string | null } | null; duplicate: boolean }>(
        `/api/orders/${orderId}/demo-pay`,
        { method: "POST", body: JSON.stringify({ scenario: selectedScenario }) },
      ),
    onSuccess: async (result) => {
      if (result.order) setCompletedOrder(result.order);
      setView("result");
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await queryClient.invalidateQueries({ queryKey: ["balance"] });
    },
  });

  // Real payment via Platega: create a checkout transaction, open the payment
  // form and poll the status back here (the webhook is the primary channel).
  const plategaPayMutation = useMutation({
    mutationFn: (orderId: string) => api<{pending:boolean;duplicate:boolean;redirect:string|null;transactionId:string}>(
      `/api/orders/${orderId}/pay`, { method: "POST", body: "{}" }),
    onSuccess: async (result) => {
      if(!result.redirect){ setPayNote("Платёж уже обработан: обновите заказ."); return; }
      window.open(result.redirect,"_blank","noopener,noreferrer");
      setPayNote("Переходим к оплате… Оставьте окно оплаты открытым.");
      setPlategaPayId(result.transactionId);
    },
    onError: (err) => setPayNote(err instanceof Error ? err.message : "Ошибка платежа"),
  });

  const retryMutation = useMutation({
    mutationFn: (orderId: string) => api<{ status: string }>(`/api/orders/${orderId}/retry`, { method: "POST", body: "{}" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      setToast("Повторная выдача завершена.");
      window.setTimeout(() => setToast(""), 3_000);
    },
  });

  const expireMutation = useMutation({
    mutationFn: () => api<{ subscription: Subscription }>("/api/demo/expire", { method: "POST", body: "{}" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      setToast("Демо-доступ завершён, задание отзыва обработано.");
      window.setTimeout(() => setToast(""), 3_500);
    },
    onError: (error) => notify(error.message),
  });

  const rotateMutation = useMutation({
    mutationFn: () => api<{ profileUrl: string }>("/api/me/subscription/rotate-url", { method: "POST", body: "{}" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      setToast("Ссылка обновлена. Старая ссылка больше не работает.");
      window.setTimeout(() => setToast(""), 3_500);
    },
    onError: (error) => notify(error.message),
  });

  const plans = plansQuery.data?.plans ?? [];
  const subscription = meQuery.data?.subscription;
  const currentStatus = subscription?.status ?? "none";
  const latestOrder = completedOrder ?? null;
  const canUseDemo = sessionQuery.isSuccess && configQuery.data?.demoPaymentsEnabled === true;
  const plategaEnabled = sessionQuery.isSuccess && configQuery.data?.plategaEnabled === true;
  const selectedScenarioLabel = useMemo(() => ({
    success: "Оплата прошла",
    cancelled: "Оплата отменена",
    provisioning_failure: "Ошибка выдачи",
    amount_mismatch: "Проверка суммы",
  }[scenario]), [scenario]);

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 3_500);
  }

  async function copyValue(value: string, message: string) {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(value);
      notify(message);
    } catch {
      notify("Не удалось скопировать автоматически. Выделите ссылку вручную.");
    } finally {
      setCopying(false);
    }
  }

  async function beginCheckout(plan: Plan) {
    setSelectedPlan(plan);
    setScenario("success");
    try {
      const result = await createOrderMutation.mutateAsync(plan);
      setCompletedOrder(result.order);
      setView("checkout");
    } catch {
      // TanStack Query keeps the actionable error for the plan screen.
    }
  }

  function goTab(tab: Tab) {
    setActiveTab(tab);
    setView("tab");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  const startButtonLabel = currentStatus === "active" ? "Продлить доступ" : "Выбрать тариф";
  const retryOrderId = meQuery.data?.retryOrder?.id ?? (latestOrder?.status === "provisioning_failed" ? latestOrder.id : undefined);

  const authAvailable = inTelegram ? configQuery.data?.telegramAuthEnabled === true : configQuery.data?.demoAuthEnabled === true;
  const startupLoading = !configQuery.isError && (
    configQuery.isLoading || (!tgEnv.ready && !tgEnv.failed) ||
    (tgEnv.ready && authAvailable && !sessionQuery.isSuccess && !sessionQuery.isError)
  );
  if (startupLoading) return <LoadingScreen fullScreen />;

  return (
    <div className="app-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <main className="app-frame">
        <header className="topbar">
          <div className="brand-lockup">
            <span className="brand-mark"><Image src="/brand/app-icon.png" alt="" width={37} height={37} priority /></span>
            <span className="brand-name">Simpsons VPN</span>
          </div>
          <div className="topbar-actions"><span className="environment-chip"><span className="environment-dot" />{tgEnv.failed ? "ОШИБКА SDK" : !tgEnv.ready ? "ПОДКЛЮЧЕНИЕ" : inTelegram ? "TELEGRAM MINI APP" : "ДЕМО-СРЕДА"}</span><button type="button" className="topbar-profile" onClick={() => goTab("profile")} aria-label="Профиль" title="Профиль"><Icon name="user" size={19} /></button></div>
        </header>

        {view === "tab" && activeTab === "home" && (
          <section className="view-content home-view" aria-labelledby="home-title">
            <div className="hero-copy">
              <p className="eyebrow">{meQuery.data?.user.displayName ? `ЗДРАВСТВУЙТЕ, ${meQuery.data.user.displayName}` : "ЛИЧНОЕ ПРОСТРАНСТВО"}</p>
              <h1 id="home-title">Связь, которая<br /><span>остаётся вашей.</span></h1>
              <p className="hero-subtitle">Управляйте подпиской в одном месте. Без повторного импорта при продлении.</p>
            </div>

            <section className={`status-card ${currentStatus === "active" ? "status-card-active" : ""}`} aria-label="Статус подписки">
              <div className="status-card-top">
                <span className="card-label"><Icon name="shield" size={16} />МОЯ ПОДПИСКА</span>
                <StatusPill status={currentStatus} />
              </div>
              {subscription?.status === "active" ? (
                <>
                  <div className="status-main"><strong>{subscription.plan?.title ?? "Доступ"}</strong><span>доступ оформлен</span></div>
                  <div className="expiry-line"><span>Действует до</span><strong>{formatDate(subscription.expiresAt)} МСК</strong></div>
                </>
              ) : subscription?.status === "provisioning" ? (
                <div className="status-main"><strong>Настраиваем подписку</strong><span>профиль скоро появится</span></div>
              ) : subscription?.status === "expired" ? (
                <div className="status-main"><strong>Пора продлить</strong><span>профиль сохранится после продления</span></div>
              ) : subscription?.status === "support_required" ? (
                <div className="status-main"><strong>Проверяем доступ</strong><span>заказ сохранён, требуется повтор</span></div>
              ) : (
                <div className="status-main"><strong>Начните с тарифа</strong><span>30, 60 или 90 дней на выбор</span></div>
              )}
              <div className="status-card-footer"><span className="demo-live-dot" />Демо · реальный VPN-шлюз не подключён</div>
            </section>

            <button className="button button-primary button-large" onClick={() => { void plansQuery.refetch(); setView("plans"); }}>
              <span>{startButtonLabel}</span><Icon name="arrow" size={19} />
            </button>
            {!canUseDemo && inTelegram && configQuery.data?.telegramAuthEnabled === false && (
              <div className="inline-notice" role="status">Telegram-вход не настроен: укажите <code>TELEGRAM_BOT_TOKEN</code> на сервере приложения.</div>
            )}
            {!canUseDemo && tgEnv.ready && !inTelegram && configQuery.data?.demoAuthEnabled === false && (
              <div className="inline-notice" role="status">Откройте мини-апп через Telegram-бота или запустите локально с <code>DEMO_AUTH_ENABLED=true</code>.</div>
            )}
            {tgEnv.failed && <div className="inline-error" role="alert">Не удалось загрузить Telegram SDK. Проверьте соединение и <button className="text-action" onClick={() => window.location.reload()}>обновите страницу</button>. {configQuery.data?.demoAuthEnabled && <button className="text-action" onClick={() => setTelegramSdkStatus("demo")}>Открыть отдельную демо-сессию</button>}</div>}
            {configQuery.isLoading && <div className="loading-line"><span className="spinner" />Подключаем приложение…</div>}
            {configQuery.isError && <div className="inline-error">Не удалось загрузить настройки приложения. <button className="text-action" onClick={() => configQuery.refetch()}>Повторить</button></div>}
            {sessionQuery.isError && (inTelegram ? configQuery.data?.telegramAuthEnabled : configQuery.data?.demoAuthEnabled) && (
              <div className="inline-error" role="alert">{sessionQuery.error instanceof ApiError && sessionQuery.error.code === "session_cookie_blocked" ? sessionQuery.error.message : (inTelegram ? "Не удалось войти через Telegram." : "Не удалось открыть демо-сессию.")} <button className="text-action" onClick={() => sessionQuery.refetch()}>Повторить</button></div>
            )}

            {configQuery.data?.rouletteEnabled && <button className="roulette-entry" onClick={() => setView("roulette")} disabled={!canUseDemo}><span className="roulette-entry-icon" aria-hidden="true">✦</span><span><strong>Ежедневная рулетка</strong><small>Бесплатная прокрутка и демо-призы</small></span><span aria-hidden="true">→</span></button>}
            <div className="account-grid"><button className="account-card account-tile" onClick={() => goTab("balance")}><strong>Баланс · {homeBalance.data ? formatKopecks(homeBalance.data.amountKopecks) : "—"}</strong><small>Пополнить и история →</small></button><button className="account-card account-tile" onClick={() => goTab("referrals")}><strong>Рефералы · {homeReferrals.data?.referrals.length ?? "—"}</strong><small>Пригласить друзей →</small></button></div>
            <section className="how-card">
              <div className="section-heading"><div><p className="eyebrow">ВСЁ ПРОСТО</p><h2>Как это работает</h2></div><span className="spark-badge"><Icon name="spark" size={17} /></span></div>
              <ol className="steps-list">
                <li><span className="step-number">01</span><div><strong>Выберите период</strong><small>30, 60 или 90 дней</small></div></li>
                <li><span className="step-number">02</span><div><strong>Подтвердите заказ</strong><small>Здесь — только симуляция оплаты</small></div></li>
                <li><span className="step-number">03</span><div><strong>Ссылка останется вашей</strong><small>Продление не меняет ссылку профиля</small></div></li>
              </ol>
            </section>

            <div className="small-disclaimer"><Icon name="shield" size={15} /><span>Демо показывает управление подпиской, а не реальное VPN-подключение.</span></div>
          </section>
        )}

        {view === "tab" && activeTab === "subscription" && (
          <section className="view-content" aria-labelledby="subscription-title">
            <div className="page-heading"><p className="eyebrow">ДОСТУП И ПРОФИЛЬ</p><h1 id="subscription-title">Подписка</h1><p>Срок, состояние и ваша ссылка — в одном месте.</p></div>
            <DemoBanner />
            {meQuery.isLoading && <LoadingCard label="Загружаем подписку…" />}
            {meQuery.isError && <RetryCard label="Не удалось загрузить подписку." onRetry={() => meQuery.refetch()} />}
            {!meQuery.isLoading && !meQuery.isError && (
              <SubscriptionPanel
                subscription={subscription}
                canUseDemo={canUseDemo}
                retryOrderId={retryOrderId}
                retryPending={retryMutation.isPending}
                onRetry={() => retryOrderId && retryMutation.mutate(retryOrderId)}
                onChoose={() => setView("plans")}
                onCopy={(value) => void copyValue(value, "Демо-ссылка скопирована. Она не подключает VPN.")}
                onRotate={() => {
                  if (window.confirm("Создать новую ссылку? Старая ссылка сразу перестанет работать.")) rotateMutation.mutate();
                }}
                onExpire={() => {
                  if (window.confirm("Завершить подписку сейчас? Это только демонстрация состояния истечения.")) expireMutation.mutate();
                }}
                copying={copying}
                rotatePending={rotateMutation.isPending}
                expirePending={expireMutation.isPending}
              />
            )}
          </section>
        )}

        {view === "tab" && activeTab === "balance" && <BalanceTab enabled={sessionQuery.isSuccess} demo={configQuery.data?.demoPaymentsEnabled === true} platega={configQuery.data?.plategaEnabled === true} />}
        {view === "tab" && activeTab === "referrals" && <ReferralsTab enabled={sessionQuery.isSuccess} />}
        {view === "tab" && activeTab === "profile" && <ProfileTab enabled={sessionQuery.isSuccess} onSupport={() => goTab("support")} onInfo={() => goTab("info")} onAdmin={adminAccess.data?.admin ? () => goTab("admin") : undefined} />}
        {view === "tab" && activeTab === "admin" && adminAccess.data?.admin && <AdminPanel onBack={() => goTab("profile")} />}
        {view === "tab" && activeTab === "info" && <InfoTab onBack={() => goTab("profile")} privacyUrl={configQuery.data?.privacyUrl} termsUrl={configQuery.data?.termsUrl} supportEmail={configQuery.data?.supportEmail} />}
        {view === "tab" && activeTab === "support" && (
          <section className="view-content support-view" aria-labelledby="support-title">
            <div className="page-heading"><p className="eyebrow">МЫ НА СВЯЗИ</p><h1 id="support-title">Поддержка</h1></div>
            <section className="account-card"><h2>Связаться с поддержкой</h2>{configQuery.data?.supportTelegramUrl && <p><a href={configQuery.data.supportTelegramUrl} target="_blank" rel="noreferrer">Telegram поддержки ↗</a></p>}{configQuery.data?.supportEmail && <p><a href={`mailto:${configQuery.data.supportEmail}`}>{configQuery.data.supportEmail}</a></p>}{!configQuery.data?.supportTelegramUrl && !configQuery.data?.supportEmail && <p>Контакты поддержки пока не настроены.</p>}<p>В обращении укажите номер заказа из раздела «Подписка». Ссылки подписки и ключи в переписку не отправляйте.</p></section>
            <section className="account-card"><h2>Документы</h2><p><a href={configQuery.data?.privacyUrl} target="_blank" rel="noreferrer">Политика конфиденциальности ↗</a></p><p><a href={configQuery.data?.termsUrl} target="_blank" rel="noreferrer">Пользовательское соглашение ↗</a></p></section>
            <section className="account-card happ-help"><h2>Как подключить ключ VPN в Happ</h2>
              <ol>
                <li>Скопируйте ссылку подписки — она находится в разделе «Подписка».</li>
                <li>Откройте приложение Happ (App Store или Google Play).</li>
                <li>Выберите добавление подписки по ссылке.</li>
                <li>Вставьте ссылку и сохраните профиль.</li>
                <li>Выберите нужную локацию (Германия, Нидерланды, Финляндия, Россия) и включите подключение.</li>
              </ol>
              <p>Если подключение не устанавливается: проверьте срок подписки, обновите профиль по ссылке заново и при повторяющейся ошибке напишите в поддержку.</p>
            </section>
            <button className="back-link" onClick={() => goTab("profile")}>← Профиль</button>
          </section>
        )}

        {view === "roulette" && configQuery.data?.rouletteEnabled && <Roulette onBack={() => goTab("home")} enabled={canUseDemo} />}

        {view === "plans" && (
          <section className="view-content" aria-labelledby="plans-title">
            <button className="back-link" onClick={() => setView("tab")}><span aria-hidden="true">←</span> Назад</button>
            <div className="page-heading compact-heading"><p className="eyebrow">ВЫБЕРИТЕ СРОК</p><h1 id="plans-title">Тарифы</h1><p>Точная длительность. Цена загружается из каталога сервера.</p></div>
            <div className="demo-note"><span className="note-icon"><Icon name="spark" size={16} /></span><span>Тарифы: оплата — реальная через Platega; VPN-сеть не подключена, подписки выдаются как демо-инструкция. Демо-оплата доступна только владельцу при включённом демо.</span></div>
            {plansQuery.data?.discount && <div className="roulette-active">Скидка −{plansQuery.data.discount.percent}% на все тарифы · до {formatDate(plansQuery.data.discount.expiresAt)} МСК</div>}
            {plansQuery.isLoading && <LoadingCard label="Загружаем тарифы…" />}
            {plansQuery.isError && <RetryCard label="Не удалось загрузить тарифы." onRetry={() => plansQuery.refetch()} />}
            {plansQuery.data && (
              <div className="plan-list">
                {plans.map((plan, index) => (
                  <article className={`plan-card ${index === 1 ? "plan-featured" : ""}`} key={plan.code}>
                    {index === 1 && <span className="popular-label">ПОПУЛЯРНЫЙ ВЫБОР</span>}
                    <div className="plan-card-main"><div><h2>{plan.code === "lifetime" ? "Навсегда" : <>{plan.durationDays}<small>дней</small></>}</h2><p>{plan.code === "lifetime" ? `Ручная выдача · в наличии ${plan.available ?? 0}` : plan.durationDays === 30 ? "На месяц" : plan.durationDays === 60 ? "На два месяца" : "На три месяца"}</p></div><span className="plan-spark"><Icon name="spark" size={17} /></span></div>
                    {plan.description && <p className="plan-description">{plan.description}</p>}
                    {(plan.devices || plan.traffic || plan.locations) && (
                      <ul className="plan-specs">
                        {plan.devices && <li><span>Устройства</span><strong>{plan.devices}</strong></li>}
                        {plan.traffic && <li><span>Трафик</span><strong>{plan.traffic}</strong></li>}
                        {plan.locations && <li><span>Локации</span><strong>{plan.locations}</strong></li>}
                      </ul>
                    )}
                    <div className="plan-divider" />
                    <div className="plan-price-row"><div><span>Итого {plan.originalPriceKopecks > plan.priceKopecks && <del>{formatKopecks(plan.originalPriceKopecks)}</del>}</span><strong>{formatKopecks(plan.priceKopecks)}</strong></div><button className="button button-primary plan-select" disabled={plan.catalogOnly || !canUseDemo || createOrderMutation.isPending} onClick={() => void beginCheckout(plan)}>
                      {plan.catalogOnly ? "Скоро" : createOrderMutation.isPending && selectedPlan?.code === plan.code ? <span className="spinner" /> : <>Выбрать<Icon name="arrow" size={17} /></>}
                    </button></div>
                  </article>
                ))}
              </div>
            )}
            {createOrderMutation.isError && <div className="inline-error" role="alert">{createOrderMutation.error.message} <button className="text-action" onClick={() => plansQuery.refetch()}>Повторить</button></div>}
            {!canUseDemo && configQuery.data?.demoAuthEnabled === false && <div className="inline-notice">Оформление реальных заказов пока недоступно.</div>}
            <p className="plan-footnote">Дневные тарифы считаются по 24 часа. «Навсегда» — демо-заказ с ручной обработкой, без реального VPN или оплаты.</p>
          </section>
        )}

        {view === "checkout" && (
          <section className="view-content" aria-labelledby="checkout-title">
            <button className="back-link" onClick={() => setView("plans")}><span aria-hidden="true">←</span> К тарифам</button>
            <div className="page-heading compact-heading"><p className="eyebrow">ПРОВЕРЬТЕ ЗАКАЗ</p><h1 id="checkout-title">Подтверждение</h1><p>Перед запуском видны срок и итоговая сумма.</p></div>
            <DemoBanner />
            <section className="checkout-summary">
              <div className="summary-line"><span>Тариф</span><strong>{completedOrder?.plan.title ?? selectedPlan?.title ?? "—"}</strong></div>
              <div className="summary-line"><span>Длительность</span><strong>{selectedPlan?.code === "lifetime" ? "Навсегда · ручная выдача" : `${completedOrder?.plan.durationDays ?? selectedPlan?.durationDays ?? 0} дней`}</strong></div>
              {selectedPlan?.delivery && <div className="summary-line"><span>Получение</span><strong>{selectedPlan.delivery}</strong></div>}
              <div className="summary-total"><span>Итого в демо-каталоге</span><strong>{formatKopecks(completedOrder?.priceKopecks ?? selectedPlan?.priceKopecks ?? 0)}</strong></div>
            </section>
            {configQuery.data?.demoScenariosEnabled && <fieldset className="scenario-fieldset">
              <legend>Выберите результат симуляции</legend>
              <label className={`scenario-option ${scenario === "success" ? "selected" : ""}`}><input type="radio" name="scenario" value="success" checked={scenario === "success"} onChange={() => setScenario("success")} /><span className="radio-mark" /><span><strong>Оплата успешна</strong><small>{selectedPlan?.code === "lifetime" ? "Демо-платёж и ручная обработка" : "Демо-платёж и выдача доступа"}</small></span></label>
              <label className={`scenario-option ${scenario === "cancelled" ? "selected" : ""}`}><input type="radio" name="scenario" value="cancelled" checked={scenario === "cancelled"} onChange={() => setScenario("cancelled")} /><span className="radio-mark" /><span><strong>Отменить оплату</strong><small>Заказ останется без списания</small></span></label>
              {selectedPlan?.code !== "lifetime" && <label className={`scenario-option ${scenario === "provisioning_failure" ? "selected" : ""}`}><input type="radio" name="scenario" value="provisioning_failure" checked={scenario === "provisioning_failure"} onChange={() => setScenario("provisioning_failure")} /><span className="radio-mark" /><span><strong>Сбой выдачи доступа</strong><small>Платёж записан, заказ ждёт повтора</small></span></label>}
              <label className={`scenario-option ${scenario === "amount_mismatch" ? "selected" : ""}`}><input type="radio" name="scenario" value="amount_mismatch" checked={scenario === "amount_mismatch"} onChange={() => setScenario("amount_mismatch")} /><span className="radio-mark" /><span><strong>Несовпадение суммы</strong><small>Заказ должен быть отклонён без доступа</small></span></label>
            </fieldset>}
            {paymentMutation.isError && <div className="inline-error" role="alert">{paymentMutation.error.message} {paymentMutation.error instanceof ApiError && paymentMutation.error.code === "discount_expired" && <button className="text-action" onClick={() => { void plansQuery.refetch(); setView("plans"); }}>Выбрать тариф заново</button>} {paymentMutation.error instanceof ApiError && paymentMutation.error.code === "insufficient_balance" && <button className="text-action" onClick={() => goTab("balance")}>Пополнить баланс</button>}</div>}
            {plategaEnabled && completedOrder && (
              <>
                <p className="safe-caption"><Icon name="shield" size={15} />Оплата реального платежа Platega. После подтверждения платежа заказ будет обработан; VPN-сеть не подключена.</p>
                {!checkoutEmail && <div className="inline-notice">Для платежа нужен email — укажите его в разделе «Профиль» и вернитесь к оформлению.</div>}
                <button className="button button-primary button-large" disabled={!checkoutEmail || plategaPayMutation.isPending || plategaPayId !== null} onClick={() => completedOrder && plategaPayMutation.mutate(completedOrder.id)}>
                  {plategaPayMutation.isPending ? <><span className="spinner" />Создаём платёж…</> : <><span>Оплатить Platega</span><Icon name="arrow" size={19} /></>}
                </button>
                {payNote && <p className={payNote.startsWith("Платёж подтверждён") ? "success-text" : "inline-error"} role="status">{payNote}</p>}
              </>
            )}
            {!plategaEnabled && <button className="button button-primary button-large" disabled={!canUseDemo || !completedOrder || paymentMutation.isPending} onClick={() => completedOrder && paymentMutation.mutate({ orderId: completedOrder.id, selectedScenario: scenario })}>
              {paymentMutation.isPending ? <><span className="spinner" />Обрабатываем…</> : <><span>{configQuery.data?.demoScenariosEnabled ? `Запустить: ${selectedScenarioLabel}` : "Оплатить"}</span><Icon name="arrow" size={19} /></>}
            </button>}
            {!plategaEnabled && <p className="safe-caption"><Icon name="shield" size={15} />{selectedPlan?.code === "lifetime" ? "После демо-оплаты заказ ждёт ручной обработки; реальные платежи и VPN не подключены." : "Сумма списывается только с демо-баланса; реальных платежей нет."}</p>}
          </section>
        )}

        {view === "result" && (
          <section className="view-content" aria-labelledby="result-title">
            <div className={`result-icon ${completedOrder?.status === "provisioning_failed" ? "result-icon-warn" : completedOrder?.status === "cancelled" ? "result-icon-neutral" : ""}`}>
              {completedOrder?.status === "provisioning_failed" ? <Icon name="help" size={28} /> : completedOrder?.status === "cancelled" ? <span>×</span> : <Icon name="check" size={29} />}
            </div>
            <div className="result-heading"><p className="eyebrow">{configQuery.data?.demoScenariosEnabled ? "ДЕМО-СЦЕНАРИЙ ЗАВЕРШЁН" : "ЗАКАЗ ОБРАБОТАН"}</p><h1 id="result-title">{completedOrder?.status === "provisioned" ? "Доступ оформлен" : completedOrder?.status === "manual_required" ? "Ожидает ручной обработки" : completedOrder?.status === "provisioning_failed" ? "Нужен повтор" : completedOrder?.status === "cancelled" ? "Оплата отменена" : "Сценарий обработан"}</h1><p>{completedOrder?.status === "provisioned" ? "Заказ сохранён, тестовая ссылка создана." : completedOrder?.status === "manual_required" ? "Оплата прошла; заказ ожидает владельца. VPN-сеть не подключена." : completedOrder?.status === "provisioning_failed" ? "Платёж записан, но шлюз не выдал доступ. Это видно и доступно для повтора." : completedOrder?.status === "cancelled" ? "Платёж не создан, доступ не продлён." : "Сверьте статус заказа ниже."}</p></div>
            {completedOrder && <section className="result-order"><div className="summary-line"><span>Номер заказа</span><strong className="reference-code">{completedOrder.reference}</strong></div><div className="summary-line"><span>Срок</span><strong>{completedOrder.plan.code === "lifetime" ? "Навсегда" : `${completedOrder.plan.durationDays} дней`}</strong></div><div className="summary-line"><span>Сумма</span><strong>{formatKopecks(completedOrder.priceKopecks)}</strong></div><div className="summary-line"><span>Состояние</span><strong>{completedOrder.status === "provisioned" ? "Оформлен · демо" : completedOrder.status === "manual_required" ? "Ожидает владельца · демо" : completedOrder.status === "provisioning_failed" ? "Ошибка выдачи" : completedOrder.status === "cancelled" ? "Отменён" : completedOrder.status}</strong></div></section>}
            <DemoBanner />
            {completedOrder?.status === "provisioning_failed" && <button className="button button-secondary button-large" disabled={retryMutation.isPending} onClick={() => retryMutation.mutate(completedOrder.id)}>{retryMutation.isPending ? <><span className="spinner" />Повторяем выдачу…</> : "Повторить выдачу"}</button>}
            {retryMutation.isError && <p className="inline-error" role="alert">{retryMutation.error.message}</p>}
            <button className="button button-primary button-large" onClick={() => goTab(completedOrder?.status === "cancelled" ? "home" : "subscription")}>
              {completedOrder?.status === "cancelled" ? "На главную" : "Перейти к подписке"}<Icon name="arrow" size={19} />
            </button>
            {completedOrder?.status === "cancelled" && <button className="button button-quiet full-width" onClick={() => setView("plans")}>Выбрать тариф ещё раз</button>}
          </section>
        )}
      </main>

      <nav className="bottom-nav" aria-label="Основная навигация">
        <button type="button" className={(view === "roulette" || (view === "tab" && activeTab === "home")) ? "nav-item nav-active" : "nav-item"} onClick={() => goTab("home")} aria-current={view === "tab" && activeTab === "home" ? "page" : undefined}><Icon name="home" size={20} /><span>Главная</span></button>
        <button type="button" className={((view !== "tab" && view !== "roulette") || (view === "tab" && activeTab === "subscription")) ? "nav-item nav-active" : "nav-item"} onClick={() => goTab("subscription")} aria-current={view === "tab" && activeTab === "subscription" ? "page" : undefined}><Icon name="spark" size={20} /><span>Подписка</span></button>
        <button type="button" className={view === "tab" && activeTab === "balance" ? "nav-item nav-active" : "nav-item"} onClick={() => goTab("balance")} aria-current={view === "tab" && activeTab === "balance" ? "page" : undefined}><Icon name="wallet" size={20} /><span>Баланс</span></button>
        <button type="button" className={view === "tab" && activeTab === "referrals" ? "nav-item nav-active" : "nav-item"} onClick={() => goTab("referrals")} aria-current={view === "tab" && activeTab === "referrals" ? "page" : undefined}><Icon name="users" size={20} /><span>Рефералы</span></button>
        <button type="button" className={view === "tab" && activeTab === "support" ? "nav-item nav-active" : "nav-item"} onClick={() => goTab("support")} aria-current={view === "tab" && activeTab === "support" ? "page" : undefined}><Icon name="chat" size={20} /><span>Поддержка</span></button>
      </nav>
      {toast && <div className="toast-message" role="status" aria-live="polite"><span className="toast-check"><Icon name="check" size={15} /></span>{toast}</div>}
    </div>
  );
}

function DemoBanner() {
  return <div className="demo-banner"><span className="banner-lock"><Icon name="shield" size={16} /></span><span><strong>Демо-режим</strong><small>VPN-сеть не подключена; оплата — реальная через Platega.</small></span></div>;
}

function LoadingCard({ label }: { label: string }) {
  return <LoadingScreen label={label} />;
}

function RetryCard({ label, onRetry }: { label: string; onRetry: () => void }) {
  return <div className="retry-card"><p>{label}</p><button className="button button-secondary" onClick={onRetry}>Повторить</button></div>;
}

function HealthRow({ label, item }: { label: string; item?: HealthItem }) {
  return <div className="health-row"><div><strong>{label}</strong><small>{item?.note ?? "Проверка ещё не выполнялась"}</small></div><span className={`health-state ${item?.state === "healthy" ? "health-good" : item?.state === "degraded" ? "health-warn" : ""}`}><span className="health-dot" />{healthLabel(item?.state ?? "unconfigured")}</span></div>;
}

function SubscriptionPanel({
  subscription,
  canUseDemo,
  retryOrderId,
  retryPending,
  onRetry,
  onChoose,
  onCopy,
  onRotate,
  onExpire,
  copying,
  rotatePending,
  expirePending,
}: {
  subscription?: Subscription;
  canUseDemo: boolean;
  retryOrderId?: string;
  retryPending: boolean;
  onRetry: () => void;
  onChoose: () => void;
  onCopy: (value: string) => void;
  onRotate: () => void;
  onExpire: () => void;
  copying: boolean;
  rotatePending: boolean;
  expirePending: boolean;
}) {
  const status = subscription?.status ?? "none";
  if (status === "none") {
    return <section className="empty-card"><span className="empty-symbol"><Icon name="link" size={25} /></span><p className="eyebrow">ПОКА ПУСТО</p><h2>Здесь будет ваша подписка</h2><p>После выбора срока появится статус заказа, дата окончания и постоянная ссылка профиля.</p><button className="button button-primary full-width" onClick={onChoose} disabled={!canUseDemo}>Выбрать тариф<Icon name="arrow" size={18} /></button></section>;
  }
  if (status === "provisioning") {
    return <section className="lifecycle-card"><span className="lifecycle-spinner"><span className="spinner" /></span><StatusPill status={status} /><h2>Готовим ваш профиль</h2><p>Платёж и задание выдачи сохранены. В демо это занимает пару секунд; если шлюз недоступен, заказ останется виден для повтора.</p><div className="progress-track"><span /></div><div className="progress-caption"><span>Заказ принят</span><span>Доступ готовится</span></div></section>;
  }
  if (status === "support_required") {
    return <section className="lifecycle-card lifecycle-warn"><span className="lifecycle-symbol"><Icon name="help" size={24} /></span><StatusPill status={status} /><h2>Оплаченный заказ требует внимания</h2><p>Сбой выдачи не отменяет платёж. Повторный запуск использует тот же заказ и не добавляет срок дважды.</p>{retryOrderId && <button className="button button-secondary full-width" disabled={!canUseDemo || retryPending} onClick={onRetry}>{retryPending ? <><span className="spinner" />Повторяем…</> : "Повторить выдачу доступа"}</button>}</section>;
  }

  const isExpired = status === "expired";
  return (
    <>
      <section className={`subscription-card ${isExpired ? "subscription-expired" : ""}`}>
        <div className="subscription-card-head"><StatusPill status={status} /><span className="subscription-spark"><Icon name="spark" size={19} /></span></div>
        <p className="eyebrow">ВАШ ТАРИФ</p>
        <h2>{subscription?.plan?.title ?? "Simpsons VPN"}</h2>
        <div className="expiry-display"><span>{isExpired ? "Закончилась" : "Действует до"}</span><strong>{formatDate(subscription?.expiresAt ?? null)} МСК</strong></div>
        <div className="subscription-card-foot"><span><Icon name="shield" size={15} />Профиль остаётся тем же при продлении</span><span>{subscription?.plan?.durationDays ?? "—"} дней</span></div>
      </section>
      <div className="demo-warning"><span>i</span><p><strong>Это тестовая подписка.</strong> В демо нет управляемого сервера или VPN-ключа; ссылка ниже не подключает сеть.</p></div>
      {subscription?.profileUrl && (
        <section className="profile-card">
          <div className="profile-heading"><span className="profile-link-icon"><Icon name="link" size={17} /></span><div><strong>Ссылка профиля</strong><small>Секретная ссылка · показывается только вам</small></div></div>
          <div className="url-preview" title="Ссылка скрыта до копирования"><span>https://…/sub/••••••••••••</span><span className="url-lock"><Icon name="shield" size={14} /></span></div>
          <button className="button button-primary full-width" disabled={copying} onClick={() => onCopy(subscription.profileUrl!)}><Icon name="copy" size={17} />{copying ? "Копируем…" : "Скопировать ссылку"}</button>
          <details className="happ-instructions"><summary>Как добавить в Happ вручную</summary><ol><li>Скопируйте ссылку выше.</li><li>Откройте Happ и выберите добавление подписки по ссылке.</li><li>Вставьте адрес. Демо-ссылка не содержит рабочего VPN-профиля.</li></ol></details>
          <div className="profile-actions"><button className="text-action" disabled={!canUseDemo || rotatePending} onClick={onRotate}>{rotatePending ? "Обновляем…" : "Сменить ссылку"}</button><span>Старая ссылка будет отозвана</span></div>
        </section>
      )}
      <section className="connection-checks">
        <p className="eyebrow">СОСТОЯНИЕ СЕТИ</p>
        <HealthRow label="Панель управления" item={subscription?.health.ingress} />
        <HealthRow label="VPN-серверы" item={subscription?.health.upstream} />
      </section>
      {isExpired ? (
        <button className="button button-primary button-large" onClick={onChoose} disabled={!canUseDemo}>Продлить подписку<Icon name="arrow" size={19} /></button>
      ) : (
        <button className="button button-secondary full-width" onClick={onChoose} disabled={!canUseDemo}>Продлить без повторного импорта</button>
      )}
      {canUseDemo && !isExpired && <button className="demo-expire-action" disabled={expirePending} onClick={onExpire}>{expirePending ? "Завершаем…" : "Демо: смоделировать истечение"}</button>}
    </>
  );
}
