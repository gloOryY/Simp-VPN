"""Server-rendered Mini App UI for the H1Cloud Python port.

All page text, structure and templates live here in Python. The browser only
loads a small amount of vanilla JS (no TypeScript / no React bundle) for
Telegram auth, form submissions and the payment redirect/polling flow. The
existing JSON API endpoints (features/orders/platega/rolly) are reused for all
mutations, so business logic stays in one place.
"""
from __future__ import annotations

from html import escape

# ---------------------------------------------------------------------------
# Formatting helpers
# ---------------------------------------------------------------------------

def money(kopecks: int, always_cents: bool = False) -> str:
    """Format integer kopecks as rubles, e.g. 29900 -> '299 ₽', 3750 -> '37,50 ₽'."""
    negative = kopecks < 0
    abs_v = abs(kopecks)
    whole = abs_v // 100
    cents = abs_v % 100
    show_cents = always_cents or cents != 0
    whole_text = f"{whole:,}".replace(",", " ")
    body = f"{whole_text},{cents:02d}" if show_cents else whole_text
    return f"{'−' if negative else ''}{body} ₽"


def date_ru(value: str | None) -> str:
    if not value:
        return "—"
    # value is an ISO timestamp; render a compact Russian date.
    from datetime import datetime, timezone
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return value
    months = ["января", "февраля", "марта", "апреля", "мая", "июня",
              "июля", "августа", "сентября", "октября", "ноября", "декабря"]
    return f"{dt.day} {months[dt.month - 1]} {dt.year}, {dt.hour:02d}:{dt.minute:02d}"


def esc(value) -> str:
    return escape("" if value is None else str(value))


# ---------------------------------------------------------------------------
# Inline SVG icons (ported from the React Icon component)
# ---------------------------------------------------------------------------

_ICON_PATHS = {
    "moon": ('<path d="M20.4 15.4A8.8 8.8 0 0 1 8.6 3.6 8.9 8.9 0 1 0 20.4 15.4Z"/>'
             '<path d="m16.8 4.2.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5.5-1.5Z"/>'),
    "home": '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V10Z"/>',
    "link": ('<path d="M10 13.5a4.2 4.2 0 0 0 6.3.5l3-3a4.2 4.2 0 0 0-5.9-5.9l-1.7 1.7"/>'
             '<path d="M14 10.5a4.2 4.2 0 0 0-6.3-.5l-3 3a4.2 4.2 0 0 0 5.9 5.9l1.7-1.7"/>'),
    "help": ('<circle cx="12" cy="12" r="9"/>'
             '<path d="M9.6 9a2.5 2.5 0 1 1 4.7 1.2c-.8 1.2-2.3 1.4-2.3 3.3M12 17.2h.01"/>'),
    "arrow": '<path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5"/>',
    "shield": ('<path d="M12 3 19 6v5.2c0 4.7-2.9 8-7 9.8-4.1-1.8-7-5.1-7-9.8V6l7-3Z"/>'
               '<path d="m9 12 2 2 4-4"/>'),
    "copy": ('<rect x="8" y="8" width="12" height="13" rx="2"/>'
             '<path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2"/>'),
    "check": '<path d="m5 12 4 4L19 6"/>',
    "spark": ('<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z"/>'
              '<path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>'),
    "wallet": ('<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 9h18M6 3h12"/>'),
    "users": ('<circle cx="9" cy="8" r="3.5"/>'
              '<path d="M2.5 20v-1a6.5 6.5 0 0 1 13 0v1M16 5a3.5 3.5 0 0 1 0 7M17 14a6 6 0 0 1 4.5 5.8"/>'),
    "chat": ('<path d="M20.5 11.5a8.5 8.5 0 0 1-12.6 7.4L3.5 20l1.1-4.3a8.5 8.5 0 1 1 15.9-4.2Z"/>'),
    "user": ('<circle cx="12" cy="8" r="3.5"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>'),
    "refresh": ('<path d="M20 7v5h-5"/><path d="M4.6 9A8 8 0 0 1 18.2 6L20 8M4 17v-5h5"/>'
                '<path d="M19.4 15A8 8 0 0 1 5.8 18L4 16"/>'),
    "clock": ('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
}


def icon(name: str, size: int = 20) -> str:
    paths = _ICON_PATHS.get(name, "")
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" '
            f'stroke-linejoin="round" aria-hidden="true">{paths}</svg>')


# ---------------------------------------------------------------------------
# Small client JS: Telegram auth, form submissions, payment polling, copy
# ---------------------------------------------------------------------------

_JS = """
(function(){
  "use strict";
  async function api(url, opts){
    var o = Object.assign({credentials:'same-origin', cache:'no-store'}, opts||{});
    o.headers = Object.assign({'Content-Type':'application/json'}, o.headers||{});
    var r = await fetch(url, o);
    var d = await r.json().catch(function(){return null;});
    if(!r.ok){ var m = (d && d.error && d.error.message) || 'Ошибка запроса'; var e=new Error(m); e.code=(d&&d.error&&d.error.code)||'request_failed'; throw e; }
    return d;
  }
  function toast(msg){ var t=document.getElementById('toast'); if(!t) return; t.textContent=msg; t.classList.add('show'); clearTimeout(window.__toastT); window.__toastT=setTimeout(function(){t.classList.remove('show');},3500); }
  window.toast = toast;
  window.api = api;

  window.copyText = async function(val, msg){
    try{ await navigator.clipboard.writeText(val); toast(msg||'Скопировано.'); }
    catch(e){ toast('Не удалось скопировать автоматически. Выделите вручную.'); }
  };

  // Telegram auth: post initData; only reload on success so a failed auth
  // (network/Origin/signature/rate-limit) never loops the page forever.
  function startAuth(){
    var tg = window.Telegram && window.Telegram.WebApp;
    if(!tg || !tg.initData) return false;
    try{ tg.ready(); tg.expand(); }catch(e){}
    return fetch('/api/auth/telegram', {method:'POST', headers:{'Content-Type':'application/json'},
      credentials:'same-origin',
      body: JSON.stringify({initData: tg.initData})})
      .then(function(r){
        if(r.ok){ location.reload(); return; }
        return r.json().catch(function(){return null;}).then(function(d){
          var msg = (d && d.error && d.error.message) || 'Не удалось войти. Попробуйте снова.';
          showAuthError(msg);
        });
      })
      .catch(function(){ showAuthError('Не удалось выполнить вход. Проверьте подключение и попробуйте снова.'); });
  }
  function showAuthError(msg){
    var el = document.getElementById('auth-error');
    if(el){ el.textContent = msg; el.style.display='block'; }
    toast(msg);
  }
  window.addEventListener('load', function(){
    // The Telegram SDK is loaded asynchronously; poll until initData is
    // ready (up to ~8s), then authenticate. In the Mini App the user is
    // already inside Telegram — no manual login step is needed.
    var tries = 0;
    var timer = setInterval(function(){
      tries++;
      var tg = window.Telegram && window.Telegram.WebApp;
      if(tg && tg.initData){ clearInterval(timer); startAuth(); return; }
      if(tries > 40){
        clearInterval(timer);
        // SDK never loaded (e.g. plain browser preview). The server may have
        // issued an automatic session cookie — re-check and reload so the
        // tabs render instead of staying on the loading screen forever.
        fetch('/api/me', {credentials:'same-origin'})
          .then(function(r){ if(r.ok){ location.reload(); return; }
            document.getElementById('sdk-failed').classList.add('show'); })
          .catch(function(){ document.getElementById('sdk-failed').classList.add('show'); });
      }
    }, 200);
  });
  window.retryAuth = function(){ location.reload(); };

  // Generic form submit -> JSON API -> reload with a flash message.
  window.submitForm = async function(form, url, flashOk, flashErr){
    var btn = form.querySelector('button[type=submit], button.button');
    if(btn) btn.disabled = true;
    var fd = new FormData(form);
    var body = {}; fd.forEach(function(v,k){ body[k]=v; });
    try{
      await api(url, {method:'POST', body: JSON.stringify(body)});
      location.href = location.pathname + location.search + (flashOk ? '&msg='+encodeURIComponent(flashOk) : '');
    }catch(e){
      toast(e.message || (flashErr||'Ошибка'));
      if(btn) btn.disabled = false;
    }
  };

  // Top-up payment: create checkout, open the form, poll status back here.
  window.doTopup = async function(form){
    var btn = form.querySelector('button.button-primary');
    if(btn) btn.disabled = true;
    var fd = new FormData(form);
    var body = {amountKopecks: Math.round(Number(fd.get('amount'))*100), provider: fd.get('provider')};
    try{
      var res = await api('/api/balance/topup', {method:'POST', body: JSON.stringify(body),
        headers: {'Idempotency-Key': (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36)+Math.random().toString(36).slice(2)});});
      if(!res.redirect){ toast(res.duplicate ? 'Платёж уже обработан; обновите баланс.' : 'Платёж обработан.'); location.reload(); return; }
      toast('Переходим к оплате… Оставьте окно открытым.');
      window.open(res.redirect, '_blank', 'noopener,noreferrer');
      var tid = res.transactionId;
      var tick = async function(){
        try{
          var st = await api('/api/payments/'+tid);
          if(st.status==='confirmed'){ toast('Платёж подтверждён, баланс пополнен.'); location.reload(); return; }
          if(['canceled','chargebacked','amount_mismatch'].indexOf(st.status)>=0){
            toast('Платёж завершён со статусом: '+st.status+'.'); location.reload(); return;
          }
        }catch(e){}
        setTimeout(tick, 4000);
      };
      setTimeout(tick, 2500);
    }catch(e){ toast(e.message || 'Ошибка платежа'); if(btn) btn.disabled=false; }
  };

  // Order payment (checkout view): start a real payment and poll.
  window.doPayOrder = async function(orderId, emailOk){
    if(!emailOk){ toast('Для платежа нужен email — укажите его в разделе «Профиль».'); return; }
    var btn = document.getElementById('pay-order-btn'); if(btn) btn.disabled = true;
    try{
      var res = await api('/api/orders/'+orderId+'/pay', {method:'POST', body:'{}'});
      if(!res.redirect){ toast('Платёж уже обработан: обновите заказ.'); location.reload(); return; }
      toast('Переходим к оплате… Оставьте окно оплаты открытым.');
      window.open(res.redirect, '_blank', 'noopener,noreferrer');
      var tid = res.transactionId;
      var tick = async function(){
        try{
          var st = await api('/api/payments/'+tid);
          if(st.status==='confirmed'){ toast('Платёж подтверждён, заказ обрабатывается.'); location.reload(); return; }
          if(['canceled','chargebacked','amount_mismatch'].indexOf(st.status)>=0){ toast('Платёж завершён со статусом: '+st.status+'.'); location.reload(); return; }
        }catch(e){}
        setTimeout(tick, 4000);
      };
      setTimeout(tick, 2500);
    }catch(e){ toast(e.message || 'Ошибка платежа'); if(btn) btn.disabled=false; }
  };

  // Demo-pay scenario (demo mode only).
  window.doDemoPay = async function(orderId, scenario){
    var btn = document.getElementById('demo-pay-btn'); if(btn) btn.disabled = true;
    try{
      var res = await api('/api/orders/'+orderId+'/demo-pay', {method:'POST', body: JSON.stringify({scenario: scenario})});
      location.href = location.pathname + location.search + '&view=result&msg='+encodeURIComponent(res.order ? 'Сценарий выполнен.' : 'Сценарий выполнен.');
    }catch(e){ toast(e.message || 'Ошибка'); if(btn) btn.disabled=false; }
  };

  window.doRetry = async function(orderId){
    var btn = document.getElementById('retry-btn'); if(btn) btn.disabled = true;
    try{ await api('/api/orders/'+orderId+'/retry', {method:'POST', body:'{}'});
      location.href = location.pathname + location.search + '&msg='+encodeURIComponent('Повторная выдача завершена.'); }
    catch(e){ toast(e.message || 'Ошибка'); if(btn) btn.disabled=false; }
  };
  window.doRotate = async function(){
    if(!confirm('Создать новую ссылку? Старая ссылка сразу перестанет работать.')) return;
    var btn = document.getElementById('rotate-btn'); if(btn) btn.disabled = true;
    try{ await api('/api/me/subscription/rotate-url', {method:'POST', body:'{}'});
      location.href = location.pathname + location.search + '&msg='+encodeURIComponent('Ссылка обновлена. Старая ссылка больше не работает.'); }
    catch(e){ toast(e.message || 'Ошибка'); if(btn) btn.disabled=false; }
  };
  window.doExpire = async function(){
    if(!confirm('Завершить подписку сейчас?')) return;
    try{ await api('/api/demo/expire', {method:'POST', body:'{}'});
      location.href = location.pathname + location.search + '&msg='+encodeURIComponent('Подписка завершена.'); }
    catch(e){ toast(e.message || 'Ошибка'); }
  };
  window.doSpin = async function(){
    var btn = document.getElementById('spin-btn'); if(btn) btn.disabled = true;
    try{ await api('/api/roulette', {method:'POST', body:'{}'});
      location.href = location.pathname + location.search + '&msg='+encodeURIComponent('Прокрутка завершена.'); }
    catch(e){ toast(e.message || 'Ошибка'); if(btn) btn.disabled=false; }
  };
})();
"""


# ---------------------------------------------------------------------------
# Page shell
# ---------------------------------------------------------------------------

_TAB_NAV = [
    ("home", "home", "Главная"),
    ("subscription", "spark", "Подписка"),
    ("balance", "wallet", "Баланс"),
    ("referrals", "users", "Рефералы"),
    ("support", "chat", "Поддержка"),
]


def _nav(active_tab: str, view: str, roulette_enabled: bool) -> str:
    items = []
    for tab, icon_name, label in _TAB_NAV:
        active = (view == "tab" and active_tab == tab) or (view == "roulette" and tab == "home")
        cls = "nav-item nav-active" if active else "nav-item"
        href = f"/?view=tab&tab={tab}"
        items.append(f'<a class="{cls}" href="{href}">{icon(icon_name, 20)}<span>{esc(label)}</span></a>')
    return f'<nav class="bottom-nav">{"".join(items)}</nav>'


def page(body: str, *, view: str = "tab", tab: str = "home", title: str = "Simpsons VPN",
         flash: str = "", env_label: str = "", show_nav: bool = True,
         review_code: str = "") -> str:
    flash_html = ""
    if flash:
        flash_html = (f'<div id="toast" class="toast-message show" role="status" aria-live="polite">'
                      f'<span class="toast-check">{icon("check", 15)}</span>{esc(flash)}</div>')
    sdk_failed = '<div id="sdk-failed" class="inline-error" role="alert" style="display:none">' \
                 'Не удалось загрузить Telegram SDK. <button class="text-action" onclick="retryAuth()">Повторить</button></div>'
    auth_error = '<div id="auth-error" class="inline-error" role="alert" style="display:none"></div>'
    review_badge = ""
    if review_code:
        review_badge = f'<footer class="app-footer"><span>Ревью-код провайдера: <strong>{esc(review_code)}</strong></span></footer>'
    return f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="#0D1320"/>
<title>{esc(title)}</title>
<link rel="stylesheet" href="/app.css"/>
<link rel="icon" href="/brand/app-icon.png"/>
</head>
<body>
<div class="app-shell">
  <div class="ambient ambient-one"></div>
  <div class="ambient ambient-two"></div>
  <main class="app-frame">
    <header class="topbar">
      <div class="brand-lockup">
        <span class="brand-mark"><img src="/brand/app-icon.png" alt=""/></span>
        <span class="brand-name">Simpsons VPN</span>
      </div>
      <div class="topbar-actions">
        <a class="topbar-profile" href="/?view=tab&tab=profile" aria-label="Профиль" title="Профиль">{icon("user", 19)}</a>
      </div>
    </header>
    {sdk_failed}
    {auth_error}
    {body}
  </main>
  {_nav(tab, view, False) if show_nav else ""}
  {flash_html}
  {review_badge}
</div>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<script>{_JS}</script>
</body>
</html>"""
