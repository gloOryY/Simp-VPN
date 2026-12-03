"""View renderers for the server-rendered Mini App.

Each renderer takes a context dict (config, user, subscription, balance,
referrals, profile, plans, order, roulette, admin, flash, view, tab) and
returns the inner HTML for that screen. All user-facing text lives here.
"""
from __future__ import annotations

from python_port.webui import esc, icon, money, date_ru


# ---------------------------------------------------------------------------
# Shared fragments
# ---------------------------------------------------------------------------

def status_pill(status: str) -> str:
    labels = {"active": "Оформлена", "provisioning": "Готовим доступ",
              "expired": "Срок завершён", "support_required": "Нужна помощь",
              "none": "Пока без подписки"}
    tones = {"active": "pill-active", "provisioning": "pill-progress",
             "support_required": "pill-warn", "expired": "pill-neutral",
             "none": "pill-neutral"}
    label = labels.get(status, "Пока без подписки")
    tone = tones.get(status, "pill-neutral")
    return f'<span class="status-pill {tone}"><span class="status-dot"></span>{esc(label)}</span>'


def health_label(state: str) -> str:
    return {"healthy": "Проверено", "degraded": "Есть сбой",
            "unreachable": "Недоступно"}.get(state, "Не настроено")


def health_row(label: str, item) -> str:
    state = (item or {}).get("state", "unconfigured")
    note = (item or {}).get("note", "Проверка ещё не выполнялась")
    tone = "health-good" if state == "healthy" else ("health-warn" if state == "degraded" else "")
    return (f'<div class="health-row"><div><strong>{esc(label)}</strong>'
            f'<small>{esc(note)}</small></div>'
            f'<span class="health-state {tone}"><span class="health-dot"></span>'
            f'{esc(health_label(state))}</span></div>')


def demo_banner() -> str:
    return ('<div class="demo-banner"><span class="banner-lock">' + icon("shield", 16) +
            '</span><span><strong>Демо-режим</strong>'
            '<small>VPN-сеть не подключена; оплата — реальная.</small></span></div>')


def payment_soon_notice() -> str:
    # Placeholder shown on the checkout step when the payment provider has not
    # been connected yet: the order is created and saved, but real payment is
    # about to be enabled. The user sees a clear status instead of a dead button.
    return ('<div class="inline-notice payment-soon">' + icon("clock", 16) +
            '<div><strong>Оплата скоро будет доступна</strong>'
            '<span>Заказ создан и сохранён. Как только подключён платёжный провайдер, '
            'здесь появится кнопка оплаты — вам не нужно повторять оформление.</span></div></div>')


def loading_card(label: str) -> str:
    return f'<div class="loading-card"><span class="spinner"></span><span>{esc(label)}</span></div>'


def video_loader(label: str = "Загружаем приложение…", full_screen: bool = False) -> str:
    """Decorative loading screen with the animated loader video (dancing Homer).

    The video never controls when loading ends — purely decorative, safe to use
    for the auth/pending state.
    """
    cls = "video-only-loader video-only-loader-full" if full_screen else "video-only-loader"
    return (f'<div class="{cls}" role="status" aria-label="{esc(label)}" aria-live="polite">'
            f'<video class="video-only-loader-video" src="/media/loading.mp4" muted playsinline '
            f'autoplay loop preload="auto" aria-hidden="true"></video></div>')


def retry_card(label: str) -> str:
    return (f'<div class="retry-card"><p>{esc(label)}</p>'
            f'<a class="button button-secondary" href="/?view=tab&tab=subscription">Повторить</a></div>')


def flash_notice(text: str) -> str:
    return f'<div class="inline-notice" role="status">{esc(text)}</div>'


def auth_pending(eyebrow: str, title: str) -> str:
    return (f'<section class="view-content"><div class="page-heading">'
            f'<p class="eyebrow">{esc(eyebrow)}</p><h1>{esc(title)}</h1></div>'
            f'{video_loader("Выполняем вход…")}</section>')


# ---------------------------------------------------------------------------
# Home
# ---------------------------------------------------------------------------

def render_home(ctx: dict) -> str:
    config = ctx["config"]
    subscription = ctx.get("subscription") or {}
    status = subscription.get("status", "none")
    user = ctx.get("user")
    display_name = user["display_name"] if user else ""
    balance = ctx.get("balance") or {}
    referrals = ctx.get("referrals") or {}
    start_label = "Продлить доступ" if status == "active" else "Выбрать тариф"

    status_main = {
        "active": ('<div class="status-main"><strong>{t}</strong><span>доступ оформлен</span></div>'
                   '<div class="expiry-line"><span>Действует до</span><strong>{exp} МСК</strong></div>'),
        "provisioning": '<div class="status-main"><strong>Настраиваем подписку</strong><span>профиль скоро появится</span></div>',
        "expired": '<div class="status-main"><strong>Пора продлить</strong><span>профиль сохранится после продления</span></div>',
        "support_required": '<div class="status-main"><strong>Проверяем доступ</strong><span>заказ сохранён, требуется повтор</span></div>',
        "none": '<div class="status-main"><strong>Начните с тарифа</strong><span>30, 60 или 90 дней на выбор</span></div>',
    }.get(status, '<div class="status-main"><strong>Начните с тарифа</strong><span>30, 60 или 90 дней на выбор</span></div>')
    status_main = status_main.format(t=esc(subscription.get("plan", {}).get("title", "Доступ") if subscription.get("plan") else "Доступ"),
                                     exp=esc(date_ru(subscription.get("expiresAt"))))

    env = config.get("environment_chip", "TELEGRAM MINI APP")
    roulette_entry = ""
    if config.get("rouletteEnabled"):
        roulette_entry = ('<a class="roulette-entry" href="/?view=roulette"><span class="roulette-entry-icon" aria-hidden="true">✦</span>'
                          '<span><strong>Ежедневная рулетка</strong><small>Бесплатная прокрутка и призы</small></span>'
                          '<span aria-hidden="true">→</span></a>')

    return f"""
<section class="view-content home-view" aria-labelledby="home-title">
  <div class="hero-copy">
    <p class="eyebrow">{esc(f"ЗДРАВСТВУЙТЕ, {display_name.upper()}" if display_name else "ЛИЧНОЕ ПРОСТРАНСТВО")}</p>
    <h1 id="home-title">Связь, которая<br/><span>остаётся вашей.</span></h1>
    <p class="hero-subtitle">Управляйте подпиской в одном месте. Без повторного импорта при продлении.</p>
  </div>
  <section class="status-card {'status-card-active' if status=='active' else ''}" aria-label="Статус подписки">
    <div class="status-card-top">
      <span class="card-label">{icon('shield', 16)}МОЯ ПОДПИСКА</span>
      {status_pill(status)}
    </div>
    {status_main}
  </section>
  <a class="button button-primary button-large" href="/?view=plans"><span>{esc(start_label)}</span>{icon('arrow', 19)}</a>
  {roulette_entry}
  <div class="account-grid">
    <a class="account-card account-tile" href="/?view=tab&tab=balance"><strong>Баланс · {esc(money(balance.get('amountKopecks', 0)) if balance else money(0))}</strong><small>Пополнить и история →</small></a>
    <a class="account-card account-tile" href="/?view=tab&tab=referrals"><strong>Рефералы · {esc(str(len(referrals.get('referrals', [])) if referrals else 0))}</strong><small>Пригласить друзей →</small></a>
  </div>
  <section class="how-card">
    <div class="section-heading"><div><p class="eyebrow">ВСЁ ПРОСТО</p><h2>Как это работает</h2></div><span class="spark-badge">{icon('spark', 17)}</span></div>
    <ol class="steps-list">
      <li><span class="step-number">01</span><div><strong>Выберите период</strong><small>30, 60 или 90 дней</small></div></li>
      <li><span class="step-number">02</span><div><strong>Подтвердите заказ</strong><small>Оплата — реальная платежным провайдером</small></div></li>
      <li><span class="step-number">03</span><div><strong>Ссылка останется вашей</strong><small>Продление не меняет ссылку профиля</small></div></li>
    </ol>
  </section>
</section>"""


# ---------------------------------------------------------------------------
# Subscription
# ---------------------------------------------------------------------------

def render_subscription(ctx: dict) -> str:
    config = ctx["config"]
    subscription = ctx.get("subscription") or {}
    status = subscription.get("status", "none")
    can_use_demo = ctx.get("can_use_demo", False)
    retry_order_id = (ctx.get("retry_order") or {}).get("id")

    if status == "none":
        panel = f"""
<section class="empty-card">
  <span class="empty-symbol">{icon('link', 25)}</span>
  <p class="eyebrow">ПОКА ПУСТО</p>
  <h2>Здесь будет ваша подписка</h2>
  <p>После выбора срока появится статус заказа, дата окончания и постоянная ссылка профиля.</p>
  <a class="button button-primary full-width" href="/?view=plans">Выбрать тариф {icon('arrow', 18)}</a>
</section>"""
    elif status == "provisioning":
        panel = f"""
<section class="lifecycle-card">
  <span class="lifecycle-spinner"><span class="spinner"></span></span>
  {status_pill(status)}
  <h2>Готовим ваш профиль</h2>
  <p>Платёж и задание выдачи сохранены. Если шлюз недоступен, заказ останется виден для повтора.</p>
  <div class="progress-track"><span></span></div>
  <div class="progress-caption"><span>Заказ принят</span><span>Доступ готовится</span></div>
</section>"""
    elif status == "support_required":
        retry_btn = ''
        if retry_order_id:
            retry_btn = (f'<button id="retry-btn" class="button button-secondary full-width" '
                         f'onclick="doRetry({jsonstr(retry_order_id)})">Повторить выдачу доступа</button>')
        panel = f"""
<section class="lifecycle-card lifecycle-warn">
  <span class="lifecycle-symbol">{icon('help', 24)}</span>
  {status_pill(status)}
  <h2>Оплаченный заказ требует внимания</h2>
  <p>Сбой выдачи не отменяет платёж. Повторный запуск использует тот же заказ и не добавляет срок дважды.</p>
  {retry_btn}
</section>"""
    else:
        is_expired = status == "expired"
        plan_title = esc((subscription.get("plan") or {}).get("title", "Simpsons VPN"))
        profile_url = subscription.get("profileUrl")
        profile_card = ""
        if profile_url:
            profile_card = f"""
<section class="profile-card">
  <div class="profile-heading"><span class="profile-link-icon">{icon('link', 17)}</span><div><strong>Ссылка профиля</strong><small>Секретная ссылка · показывается только вам</small></div></div>
  <div class="url-preview" title="Ссылка скрыта до копирования"><span>https://…/sub/••••••••••••</span><span class="url-lock">{icon('shield', 14)}</span></div>
  <button class="button button-primary full-width" onclick="copyText({jsonstr(profile_url)}, 'Ссылка скопирована.')">{icon('copy', 17)}Скопировать ссылку</button>
  <details class="happ-instructions"><summary>Как добавить в Happ вручную</summary><ol><li>Скопируйте ссылку выше.</li><li>Откройте Happ и выберите добавление подписки по ссылке.</li><li>Вставьте адрес и сохраните профиль.</li></ol></details>
  <div class="profile-actions"><button id="rotate-btn" class="text-action" onclick="doRotate()">Сменить ссылку</button><span>Старая ссылка будет отозвана</span></div>
</section>"""
        if is_expired:
            action = f'<a class="button button-primary button-large" href="/?view=plans">Продлить подписку {icon("arrow", 19)}</a>'
        else:
            action = f'<a class="button button-secondary full-width" href="/?view=plans">Продлить без повторного импорта</a>'
        expire_action = ""
        if can_use_demo and not is_expired:
            expire_action = '<button id="expire-btn" class="demo-expire-action" onclick="doExpire()">Смоделировать истечение</button>'
        panel = f"""
<section class="subscription-card {'subscription-expired' if is_expired else ''}">
  <div class="subscription-card-head">{status_pill(status)}<span class="subscription-spark">{icon('spark', 19)}</span></div>
  <p class="eyebrow">ВАШ ТАРИФ</p>
  <h2>{plan_title}</h2>
  <div class="expiry-display"><span>{'Закончилась' if is_expired else 'Действует до'}</span><strong>{esc(date_ru(subscription.get('expiresAt')))} МСК</strong></div>
  <div class="subscription-card-foot"><span>{icon('shield', 15)}Профиль остаётся тем же при продлении</span><span>{esc(subscription.get('plan', {}).get('durationDays', '—') if subscription.get('plan') else '—')} дней</span></div>
</section>
{profile_card}
<section class="connection-checks">
  <p class="eyebrow">СОСТОЯНИЕ СЕТИ</p>
  {health_row('Панель управления', subscription.get('health', {}).get('ingress'))}
  {health_row('VPN-серверы', subscription.get('health', {}).get('upstream'))}
</section>
{action}
{expire_action}"""

    return f"""
<section class="view-content" aria-labelledby="subscription-title">
  <div class="page-heading"><p class="eyebrow">ДОСТУП И ПРОФИЛЬ</p><h1 id="subscription-title">Подписка</h1><p>Срок, состояние и ваша ссылка — в одном месте.</p></div>
  {panel}
</section>"""


# ---------------------------------------------------------------------------
# Balance
# ---------------------------------------------------------------------------

def render_balance(ctx: dict) -> str:
    config = ctx["config"]
    # Production: never block the tab on a loading screen. Render the real
    # balance view immediately; when the session cookie has not been issued yet
    # (e.g. before the Telegram auth handshake completes) it simply shows the
    # empty/zero state and the JS auth fills in real data after a reload.
    balance = ctx.get("balance") or {}
    profile = ctx.get("profile") or {}
    email = profile.get("email")
    amount = balance.get("amountKopecks", 0)
    provider_enabled = config.get("paymentEnabled", False)
    transactions = balance.get("transactions", [])

    if provider_enabled:
        topup_block = f"""
<p>Платежи принимаются провайдером: СБП (НСПК) — 7%, криптоплатежи — 5%. Лимит провайдера: до <strong>10 000 ₽</strong> за операцию.</p>
<form onsubmit="event.preventDefault(); doTopup(this)">
  <label class="field-label">Сумма, ₽<input type="number" name="amount" min="100" max="10000" step="1" value="300" required/></label>
  <label class="field-label">Email для оплаты<input type="email" name="email" value="{esc(email or '')}" placeholder="you@example.com"/></label>
  <button type="submit" class="button button-primary full-width">Перейти к оплате</button>
</form>
<p class="field-hint">Лимит на пополнение: от 100 ₽ до 10 000 ₽ за одну операцию. Сумма свыше лимита отклоняется.</p>
{flash_notice('Для реальной оплаты обязателен email: его передают платежному провайдеру. Укажите адрес выше.') if not email else ''}"""
    else:
        topup_block = f"""
<p>Платёжный провайдер не подключён: пополнение зачисляется на демо-баланс.</p>
<form onsubmit="event.preventDefault(); doTopup(this)">
  <label class="field-label">Сумма, ₽<input type="number" name="amount" min="100" max="10000" step="1" value="300" required/></label>
  <button type="submit" class="button button-primary full-width">Пополнить</button>
</form>
<p class="field-hint">Лимит на пополнение: от 100 ₽ до 10 000 ₽ за одну операцию. Сумма свыше лимита отклоняется.</p>"""

    tx_rows = "".join(
        f'<div class="account-row"><div><strong>{esc(t.get("description"))}</strong>'
        f'<small>{esc(date_ru(t.get("createdAt")))} · {esc("Выполнено" if t.get("status") == "succeeded" else t.get("status"))}</small></div>'
        f'<b>{esc(("+" if t.get("amountKopecks", 0) > 0 else "") + money(t.get("amountKopecks", 0)))}</b></div>'
        for t in transactions) or '<p>Операций пока нет.</p>'

    return f"""
<section class="view-content">
  <div class="page-heading"><p class="eyebrow">КОШЕЛЁК</p><h1>Баланс</h1><p>Средства для оплаты подписки</p></div>
  <div class="account-card balance-hero"><span>Доступно на балансе</span><strong>{esc(money(amount, always_cents=True))}</strong><small>{'Реальные деньги: пополнение платежами провайдера' if provider_enabled else 'Демо-средства, не настоящие деньги'}</small></div>
  <section class="account-card">
    <h2>Пополнить баланс</h2>
    {topup_block}
  </section>
  <section class="account-card">
    <h2>Промокод</h2>
    <p>Код: <strong>WELCOME100</strong></p>
    <form onsubmit="event.preventDefault(); submitForm(this, '/api/balance/promo', 'Промокод применён.')">
      <label class="field-label">Промокод<input name="code" placeholder="Введите код"/></label>
      <button type="submit" class="button button-secondary full-width">Применить</button>
    </form>
  </section>
  <section class="account-card">
    <h2>История операций</h2>
    {tx_rows}
  </section>
  <section class="account-card">
    <h2>Сохранённые карты</h2>
    <p>Привязка карт и автоплатежи не подключены. Данные карт здесь не хранятся.</p>
  </section>
</section>"""


# ---------------------------------------------------------------------------
# Referrals
# ---------------------------------------------------------------------------

def render_referrals(ctx: dict) -> str:
    # Production: render the referral view immediately, never a loading gate.
    data = ctx.get("referrals") or {}
    referrals = data.get("referrals", [])
    bot_url = data.get("botUrl")
    app_url = data.get("appUrl")
    code = data.get("code")
    partner_status = data.get("partnerStatus")
    show_form = not partner_status

    link_block = ""
    if bot_url:
        link_block += (f'<input readonly value="{esc(bot_url)}" aria-label="Реферальная ссылка"/>'
                      f'<button class="button button-secondary full-width" onclick="copyText({jsonstr(bot_url)}, \'Ссылка скопирована.\')">Скопировать ссылку</button>')
    else:
        link_block += '<p>Ссылка появится после настройки TELEGRAM_BOT_USERNAME на сервере.</p>'
    if app_url:
        link_block += (f'<p>Ссылка на мини-апп</p><input readonly value="{esc(app_url)}" aria-label="Ссылка на мини-апп"/>'
                      f'<button class="button button-secondary full-width" onclick="copyText({jsonstr(app_url)}, \'Ссылка скопирована.\')">Скопировать ссылку на мини-апп</button>')
    else:
        link_block += '<p>Прямая ссылка на мини-апп появится после настройки TELEGRAM_MINI_APP_SHORT_NAME.</p>'

    ref_rows = "".join(
        f'<div class="account-row"><strong>{esc(r.get("displayName"))}</strong><small>{esc(date_ru(r.get("createdAt")))}</small></div>'
        for r in referrals) or '<p>Пока никто не приглашён.</p>'

    partner_block = ('<p>Заявка отправлена на рассмотрение.</p>' if partner_status else
                     (f'''
<form onsubmit="event.preventDefault(); submitForm(this, '/api/referrals/partner', 'Заявка отправлена.')">
  <label class="field-label">Канал или сайт<input name="channel" maxlength="300"/></label>
  <label class="field-label">Расскажите о себе и аудитории<textarea name="description" maxlength="2000"></textarea></label>
  <button type="submit" class="button button-primary full-width">Отправить заявку</button>
</form>'''))

    return f"""
<section class="view-content">
  <div class="page-heading"><p class="eyebrow">ПРИГЛАШАЙТЕ ДРУЗЕЙ</p><h1>Реферальная программа</h1><p>Делитесь ссылкой и получайте начисления.</p></div>
  <div class="account-grid">
    <div class="account-card"><small>Приглашено</small><strong class="metric">{esc(len(referrals))}</strong></div>
    <div class="account-card"><small>Начислено</small><strong class="metric">{esc(money(data.get('totalKopecks', 0)))}</strong></div>
  </div>
  <section class="account-card"><h2>Ваша ссылка</h2>{link_block}<p>Код: <strong>{esc(code)}</strong></p></section>
  <section class="account-card"><h2>Как это работает</h2><p>Новый пользователь переходит по ссылке в бота и открывает мини-апп. За каждое его пополнение от 100 ₽ вы получаете 25% на баланс.</p></section>
  <section class="account-card"><h2>Приглашённые</h2>{ref_rows}</section>
  <section class="account-card"><h2>Партнёрство</h2>{partner_block}</section>
</section>"""


# ---------------------------------------------------------------------------
# Profile
# ---------------------------------------------------------------------------

_SETTING_LABELS = [
    ("expiryReminder", "Напоминание об окончании"),
    ("trafficWarning", "Предупреждение о трафике"),
    ("lowBalance", "Низкий баланс"),
    ("news", "Новости"),
    ("promos", "Акции и предложения"),
]


def render_profile(ctx: dict) -> str:
    # Production: render the profile view immediately, never a loading gate.
    profile = ctx.get("profile") or {}
    settings = profile.get("notificationSettings", {})
    capabilities = ctx.get("notification_capabilities", {})
    is_admin = ctx.get("admin", False)

    def cap(key):
        return capabilities.get(key, True)

    note = ("Уведомления отправляются в чат бота. Напоминания о подписке и балансе работают при включённом боте."
            if cap("expiryReminder") else
            "Настройка «Акции и предложения» управляет рекламными сообщениями бота.")
    setting_rows = "".join(
        f'<label class="account-row"><span>{esc(label)}{(" (пока недоступно)") if not cap(key) else ""}</span>'
        f'<input type="checkbox" {"checked" if settings.get(key) else ""} disabled/> </label>'
        for key, label in _SETTING_LABELS)

    admin_link = ('<a class="account-link" href="/?view=tab&tab=admin">Администрирование <span>→</span></a>' if is_admin else "")

    return f"""
<section class="view-content">
  <div class="page-heading"><p class="eyebrow">ЛИЧНЫЙ КАБИНЕТ</p><h1>Профиль</h1><p>Ваши данные и настройки</p></div>
  <section class="account-card">
    <h2>Аккаунт</h2>
    <div class="account-row"><span>Имя</span><strong>{esc(profile.get('displayName'))}</strong></div>
    <div class="account-row"><span>Telegram ID</span><strong>{esc(profile.get('telegramId') or 'Демо')}</strong></div>
    <div class="account-row"><span>Username</span><strong>{esc('@'+profile['username'] if profile.get('username') else 'Не указан')}</strong></div>
    <div class="account-row"><span>Регистрация</span><strong>{esc(date_ru(profile.get('createdAt')))}</strong></div>
    <p>Telegram — {esc('подключён' if profile.get('telegramId') else 'не подключён')}.</p>
  </section>
  <section class="account-card">
    <h2>Email</h2>
    <p>Текущий: {esc(profile.get('email') or 'не указан')}. Адрес сохраняется без подтверждения; отправка писем не настроена.</p>
    <form onsubmit="event.preventDefault(); submitForm(this, '/api/profile', 'Email сохранён.')">
      <label class="field-label">Адрес электронной почты<input type="email" name="email" placeholder="you@example.com"/></label>
      <button type="submit" class="button button-secondary full-width">Сохранить email</button>
    </form>
  </section>
  <section class="account-card">
    <h2>Уведомления</h2>
    <p>{esc(note)}</p>
    {setting_rows}
  </section>
  <section class="account-card">
    <a class="account-link" href="/?view=tab&tab=support">Поддержка <span>→</span></a>
    <a class="account-link" href="/?view=tab&tab=info">Информация <span>→</span></a>
    {admin_link}
  </section>
</section>"""


# ---------------------------------------------------------------------------
# Info
# ---------------------------------------------------------------------------

_INFO = {
    "FAQ": [
        "Simpsons VPN — сервис подписки: вы выбираете тариф, оформляете заказ, оплачиваете его и получаете доступ на срок тарифа.",
        "Оформление: раздел «Подписка» → «Выбрать тариф» → подтверждение заказа → оплата. Заказ и его статус видны в разделе «Подписка».",
        "Платежи принимает провайдер (СБП НСПК 7%, крипто 5%): пополнение баланса — реальные деньги. VPN-сеть подключается отдельно: подписки после оплаты выдаются как инструкция.",
    ],
    "Правила": [
        "Подписочные тарифы (30, 60, 90 дней) рассчитаны на одно устройство; тариф «Навсегда» не ограничивает количество устройств.",
        "Объём трафика — безлимит. Доступные локации: Германия, Нидерланды, Финляндия, Россия.",
        "Срок действия указан в карточке тарифа. После подтверждения оплаты подписки доступ выдаётся автоматически; тариф «Навсегда» выдаётся вручную после подтверждения оплаты.",
    ],
    "Конфиденциальность": [
        "Для работы сервиса используются: Telegram ID, имя и username профиля, история заказов и настройки уведомлений; email — только если вы его указали.",
        "Данные применяются для авторизации, выдачи доступа и уведомлений о состоянии подписки.",
        "Полный перечень данных, целей и сроков хранения — в документе по ссылке.",
    ],
    "Оферта": [
        "Пользовательское соглашение описывает условия предоставления услуг, оплаты, продления и расторжения, а также ответственность сторон.",
        "Перед оформлением заказа ознакомьтесь с полным текстом по ссылке.",
    ],
    "Статусы": [
        "Заказ: «Ожидает оплаты» — создан, но не оплачен; «Готовим доступ» — оплата подтверждена, выполняется выдача; «Оформлен» — доступ активен.",
        "«Ожидает ручной обработки» — оплата прошла, заказ обрабатывается администратором (тариф «Навсегда»); «Оплата записана · нужен повтор» — сбой выдачи, доступ можно повторить.",
        "Подписка: «Активна» — действует до указанной даты; «Истекла» — срок закончился; «Требует внимания» — выдача не завершена: повторите выдачу или обратитесь в поддержку.",
    ],
    "Автоплатежи": [
        "Автопродление и сохранение карт не подключены: карты в сервисе не хранятся.",
        "По окончании срока подписку нужно продлить вручную новым заказом.",
    ],
    "Возврат": [
        "Платежи принимаются через провайдер: пополнения — реальные. Сроки и порядок возврата определяются пользовательским соглашением и платёжным провайдером.",
        "Порядок оплаты и возврата регулируется пользовательским соглашением; по вопросам возврата напишите в поддержку и укажите номер заказа.",
    ],
    "Контакты": [
        "Поддержка по электронной почте — адрес ниже.",
        "Документы доступны в разделе «Поддержка» главного меню и командой /docs в боте.",
    ],
}


def render_info(ctx: dict, section: str = "FAQ") -> str:
    config = ctx["config"]
    tabs = "".join(
        f'<a class="{"selected" if k == section else ""}" href="/?view=tab&tab=info&section={esc(k)}">{esc(k)}</a>'
        for k in _INFO)
    paragraphs = "".join(f'<p>{esc(t)}</p>' for t in _INFO.get(section, []))
    extra = ""
    if section == "Конфиденциальность" and config.get("privacyUrl"):
        extra += f'<p><a href="{esc(config["privacyUrl"])}" target="_blank" rel="noreferrer">Открыть политику ↗</a></p>'
    if section == "Оферта" and config.get("termsUrl"):
        extra += f'<p><a href="{esc(config["termsUrl"])}" target="_blank" rel="noreferrer">Открыть соглашение ↗</a></p>'
    if section == "Контакты" and config.get("supportEmail"):
        extra += f'<p><a href="mailto:{esc(config["supportEmail"])}">{esc(config["supportEmail"])}</a></p>'
    return f"""
<section class="view-content">
  <a class="back-link" href="/?view=tab&tab=profile"><span aria-hidden="true">←</span> Профиль</a>
  <div class="page-heading"><p class="eyebrow">ПОМОЩЬ И ДОКУМЕНТЫ</p><h1>Информация</h1></div>
  <div class="info-tabs">{tabs}</div>
  <section class="account-card"><h2>{esc(section)}</h2>{paragraphs}{extra}</section>
</section>"""


# ---------------------------------------------------------------------------
# Support
# ---------------------------------------------------------------------------

def render_support(ctx: dict) -> str:
    config = ctx["config"]
    contacts = ""
    if config.get("supportTelegramUrl"):
        contacts += f'<p><a href="{esc(config["supportTelegramUrl"])}" target="_blank" rel="noreferrer">Telegram поддержки ↗</a></p>'
    if config.get("supportEmail"):
        contacts += f'<p><a href="mailto:{esc(config["supportEmail"])}">{esc(config["supportEmail"])}</a></p>'
    if not contacts:
        contacts = '<p>Контакты поддержки пока не настроены.</p>'
    return f"""
<section class="view-content support-view" aria-labelledby="support-title">
  <div class="page-heading"><p class="eyebrow">МЫ НА СВЯЗИ</p><h1 id="support-title">Поддержка</h1></div>
  <section class="account-card"><h2>Связаться с поддержкой</h2>{contacts}<p>В обращении укажите номер заказа из раздела «Подписка». Ссылки подписки и ключи в переписку не отправляйте.</p></section>
  <section class="account-card"><h2>Документы</h2>
    <p><a href="{esc(config.get('privacyUrl'))}" target="_blank" rel="noreferrer">Политика конфиденциальности ↗</a></p>
    <p><a href="{esc(config.get('termsUrl'))}" target="_blank" rel="noreferrer">Пользовательское соглашение ↗</a></p>
  </section>
  <section class="account-card happ-help"><h2>Как подключить ключ VPN в Happ</h2>
    <ol>
      <li>Скопируйте ссылку подписки — она находится в разделе «Подписка».</li>
      <li>Откройте приложение Happ (App Store или Google Play).</li>
      <li>Выберите добавление подписки по ссылке.</li>
      <li>Вставьте ссылку и сохраните профиль.</li>
      <li>Выберите нужную локацию (Германия, Нидерланды, Финляндия, Россия) и включите подключение.</li>
    </ol>
    <p>Если подключение не устанавливается: проверьте срок подписки, обновите профиль по ссылке заново и при повторяющейся ошибке напишите в поддержку.</p>
  </section>
  <a class="back-link" href="/?view=tab&tab=profile">← Профиль</a>
</section>"""


# ---------------------------------------------------------------------------
# Plans
# ---------------------------------------------------------------------------

def render_plans(ctx: dict) -> str:
    config = ctx["config"]
    plans = ctx.get("plans") or []
    discount = ctx.get("discount")
    discount_line = ""
    if discount:
        discount_line = f'<div class="roulette-active">Скидка −{esc(discount["percent"])}% на все тарифы · до {esc(date_ru(discount["expiresAt"]))} МСК</div>'

    cards = []
    for index, plan in enumerate(plans):
        code = plan.get("code")
        title = "Навсегда" if code == "lifetime" else f'{plan.get("durationDays")}<small>дней</small>'
        subtitle = ("Ручная выдача · в наличии " + str(plan.get("available", 0))) if code == "lifetime" else {
            30: "На месяц", 60: "На два месяца", 90: "На три месяца",
        }.get(plan.get("durationDays"), "")
        popular = '<span class="popular-label">ПОПУЛЯРНЫЙ ВЫБОР</span>' if index == 1 else ""
        specs = ""
        if plan.get("devices") or plan.get("traffic") or plan.get("locations"):
            spec_items = "".join(
                f'<li><span>{esc(label)}</span><strong>{esc(val)}</strong></li>'
                for label, val in (("Устройства", plan.get("devices")), ("Трафик", plan.get("traffic")), ("Локации", plan.get("locations"))) if val)
            specs = f'<ul class="plan-specs">{spec_items}</ul>'
        desc = f'<p class="plan-description">{esc(plan.get("description"))}</p>' if plan.get("description") else ""
        price_html = money(plan.get("priceKopecks", 0))
        orig = plan.get("originalPriceKopecks", 0)
        orig_html = f'<del>{esc(money(orig))}</del>' if orig > plan.get("priceKopecks", 0) else ""
        select = f'<button class="button button-primary plan-select" onclick="location.href=\'/?view=checkout&code={esc(code)}\'">Выбрать {icon("arrow", 17)}</button>'
        cards.append(f"""
<article class="plan-card {'plan-featured' if index == 1 else ''}">
  {popular}
  <div class="plan-card-main"><div><h2>{title}</h2><p>{esc(subtitle)}</p></div><span class="plan-spark">{icon('spark', 17)}</span></div>
  {desc}{specs}
  <div class="plan-divider"></div>
  <div class="plan-price-row"><div><span>Итого {orig_html}</span><strong>{esc(price_html)}</strong></div>{select}</div>
</article>""")

    return f"""
<section class="view-content" aria-labelledby="plans-title">
  <a class="back-link" href="/?view=tab&tab=home"><span aria-hidden="true">←</span> Назад</a>
  <div class="page-heading compact-heading"><p class="eyebrow">ВЫБЕРИТЕ СРОК</p><h1 id="plans-title">Тарифы</h1><p>Точная длительность. Цена загружается из каталога сервера.</p></div>
  {discount_line}
  <div class="plan-list">{''.join(cards)}</div>
  <p class="plan-footnote">Дневные тарифы считаются по 24 часа. «Навсегда» — заказ с ручной обработкой после оплаты.</p>
</section>"""


# ---------------------------------------------------------------------------
# Checkout
# ---------------------------------------------------------------------------

def render_checkout(ctx: dict) -> str:
    config = ctx["config"]
    order = ctx.get("order") or {}
    selected = ctx.get("selected_plan") or {}
    email = (ctx.get("profile") or {}).get("email")
    provider_enabled = config.get("paymentEnabled", False)
    demo_scenarios = config.get("demoScenariosEnabled", False)

    if not order:
        # Payment not connected and no order was created (e.g. the browser has
        # no Telegram session yet): show the same 'payment soon' placeholder
        # instead of a bare 'order not found', since the order is not required
        # to see the status and the user does not need to re-order.
        if not provider_enabled:
            return ('<section class="view-content"><div class="page-heading"><p class="eyebrow">ПРОВЕРЬТЕ ЗАКАЗ</p>'
                    '<h1>Подтверждение</h1></div>' + payment_soon_notice() + '</section>')
        return ('<section class="view-content"><div class="page-heading"><p class="eyebrow">ПРОВЕРЬТЕ ЗАКАЗ</p><h1>Подтверждение</h1></div>'
                + flash_notice("Заказ не найден. Выберите тариф.") + '</section>')

    price = order.get("priceKopecks", 0)
    plan = order.get("plan") or {}
    is_lifetime = plan.get("code") == "lifetime"
    dur = plan.get("durationDays") or 0
    summary = f"""
<section class="checkout-summary">
  <div class="summary-line"><span>Тариф</span><strong>{esc(plan.get('title', '—'))}</strong></div>
  <div class="summary-line"><span>Длительность</span><strong>{esc('Навсегда · ручная выдача' if is_lifetime else str(dur) + ' дней')}</strong></div>
  <div class="summary-total"><span>Итого</span><strong>{esc(money(price))}</strong></div>
</section>"""

    if provider_enabled:
        action = f"""
<p class="safe-caption">{icon('shield', 15)}Оплата реального платежа. После подтверждения платежа заказ будет обработан.</p>
{flash_notice('Для платежа нужен email — укажите его в разделе «Профиль» и вернитесь к оформлению.') if not email else ''}
<button id="pay-order-btn" class="button button-primary button-large" onclick="doPayOrder('{esc(order.get('id'))}', {bool(email)})">Оплатить</button>"""
    else:
        # Payment provider not connected yet: the order is created and saved,
        # real payment is about to be enabled. Show a clear placeholder notice
        # instead of a dead demo button — the user keeps the order and gets the
        # pay button automatically once the provider goes live.
        action = payment_soon_notice()

    return f"""
<section class="view-content" aria-labelledby="checkout-title">
  <a class="back-link" href="/?view=plans"><span aria-hidden="true">←</span> К тарифам</a>
  <div class="page-heading compact-heading"><p class="eyebrow">ПРОВЕРЬТЕ ЗАКАЗ</p><h1 id="checkout-title">Подтверждение</h1><p>Перед запуском видны срок и итоговая сумма.</p></div>
  {demo_banner() if not provider_enabled else ''}
  {summary}
  {action}
</section>"""


# ---------------------------------------------------------------------------
# Result
# ---------------------------------------------------------------------------

def render_result(ctx: dict) -> str:
    order = ctx.get("order") or {}
    status = order.get("status", "")
    icon_html = {"provisioning_failed": icon("help", 28), "cancelled": "×"}.get(status, icon("check", 29))
    cls = "result-icon-warn" if status == "provisioning_failed" else ("result-icon-neutral" if status == "cancelled" else "")
    title = {"provisioned": "Доступ оформлен", "manual_required": "Ожидает ручной обработки",
             "provisioning_failed": "Нужен повтор", "cancelled": "Оплата отменена"}.get(status, "Сценарий обработан")
    desc = {"provisioned": "Заказ сохранён, ссылка создана.", "manual_required": "Оплата прошла; заказ ожидает обработки.",
            "provisioning_failed": "Платёж записан, но выдача не завершена. Доступно для повтора.",
            "cancelled": "Платёж не создан, доступ не продлён."}.get(status, "Сверьте статус заказа ниже.")
    status_text = {"provisioned": "Оформлен", "manual_required": "Ожидает обработки",
                   "provisioning_failed": "Ошибка выдачи", "cancelled": "Отменён"}.get(status, status)
    order_block = ""
    if order:
        order_block = f"""
<section class="result-order">
  <div class="summary-line"><span>Номер заказа</span><strong class="reference-code">{esc(order.get('reference'))}</strong></div>
  <div class="summary-line"><span>Срок</span><strong>{esc('Навсегда' if order.get('plan', {}).get('code') == 'lifetime' else str(order.get('plan', {}).get('durationDays', 0)) + ' дней')}</strong></div>
  <div class="summary-line"><span>Сумма</span><strong>{esc(money(order.get('priceKopecks', 0)))}</strong></div>
  <div class="summary-line"><span>Состояние</span><strong>{esc(status_text)}</strong></div>
</section>"""
    retry = ('<button id="retry-btn" class="button button-secondary button-large" onclick="doRetry(\'' + esc(order.get("id")) + '\')">Повторить выдачу</button>'
             if status == "provisioning_failed" else "")
    next_href = "/?view=tab&tab=home" if status == "cancelled" else "/?view=tab&tab=subscription"
    next_label = "На главную" if status == "cancelled" else "Перейти к подписке"
    return f"""
<section class="view-content" aria-labelledby="result-title">
  <div class="result-icon {cls}">{icon_html}</div>
  <div class="result-heading"><p class="eyebrow">ЗАКАЗ ОБРАБОТАН</p><h1 id="result-title">{esc(title)}</h1><p>{esc(desc)}</p></div>
  {order_block}
  {retry}
  <a class="button button-primary button-large" href="{next_href}">{esc(next_label)} {icon('arrow', 19)}</a>
  {('<a class="button button-quiet full-width" href="/?view=plans">Выбрать тариф ещё раз</a>') if status == 'cancelled' else ''}
</section>"""


# ---------------------------------------------------------------------------
# Roulette
# ---------------------------------------------------------------------------

def render_roulette(ctx: dict) -> str:
    config = ctx["config"]
    if not config.get("rouletteEnabled"):
        return '<section class="view-content"><div class="page-heading"><p class="eyebrow">Рулетка</p><h1>Рулетка</h1></div>' + flash_notice("Рулетка отключена.") + '</section>'
    data = ctx.get("roulette") or {}
    last = data.get("last")
    next_at = data.get("nextAt")
    discount = data.get("discount")
    prizes = data.get("prizes", [])

    def prize_label(p):
        return "Пусто" if p["kind"] == "empty" else (f"+{p['value']} ₽" if p["kind"] == "cash" else f"−{p['value']}%")

    last_label = prize_label(last) if last else "Ваш приз"
    last_icon = {"cash": "₽", "discount": "%"}.get((last or {}).get("kind"), "✦")
    result_icon = icon_html_roulette(last_icon)
    outcome = ""
    if last:
        outcome_text = {"empty": "Сегодня без приза — возвращайтесь через 24 часа.",
                        "cash": "Деньги уже на вашем балансе.",
                        "discount": "Скидка применяется автоматически к тарифам на 10 часов."}.get(last["kind"], "")
        outcome = f'<div class="roulette-outcome" aria-live="polite"><strong>{esc(last_label)}</strong><p>{esc(outcome_text)}</p></div>'
    discount_line = ""
    if discount:
        discount_line = f'<div class="roulette-active">Активная скидка <strong>−{esc(discount["percent"])}%</strong></div>'
    prize_cards = "".join(
        f'<div class="roulette-prize prize-{p["kind"]}"><span class="roulette-prize-icon" aria-hidden="true">'
        f'{"₽" if p["kind"] == "cash" else ("%" if p["kind"] == "discount" else "∅")}</span>'
        f'<strong>{esc(prize_label(p))}</strong><small>{p["weight"]/1000:.3f}%</small></div>'
        for p in prizes)

    return f"""
<section class="view-content" aria-labelledby="roulette-title">
  <a class="back-link" href="/?view=tab&tab=home"><span aria-hidden="true">←</span> На главную</a>
  <div class="roulette-hero"><p class="eyebrow">SIMPSONS VPN</p><h1 id="roulette-title">Ежедневная рулетка</h1><p>Одна бесплатная прокрутка каждые 24 часа</p></div>
  <div class="roulette-banner"><span aria-hidden="true">✦</span><div><strong>Призы для настроения</strong><p>Скидка действует 10 часов на все тарифы, деньги автоматически зачисляются на баланс.</p></div></div>
  <div class="roulette-stage"><span class="roulette-pointer" aria-hidden="true">▼</span>
    <div class="roulette-side" aria-hidden="true"><span>₽</span><strong>+3 ₽</strong></div>
    <div class="roulette-result"><span class="roulette-result-icon" aria-hidden="true">{result_icon}</span><strong>{esc(last_label)}</strong><small>{esc('Последний результат' if last else 'Узнайте, что выпадет')}</small></div>
    <div class="roulette-side" aria-hidden="true"><span>%</span><strong>−5%</strong></div>
  </div>
  <button id="spin-btn" class="button button-primary roulette-spin" onclick="doSpin()">Крутить бесплатно</button>
  {outcome}{discount_line}
  <section class="roulette-prizes"><div class="section-heading"><div><p class="eyebrow">ЧЕСТНЫЕ ШАНСЫ</p><h2>Призы рулетки</h2></div><span class="spark-badge" aria-hidden="true">✦</span></div>
  <div class="roulette-grid">{prize_cards}</div></section>
  <p class="roulette-rules">Рулетка: один прокрут в 24 часа; скидки не суммируются — применяется самая большая из действующих.</p>
</section>"""


def icon_html_roulette(ch: str) -> str:
    return f'<span aria-hidden="true" style="color:#91b9ff;font-size:25px">{esc(ch)}</span>'


# ---------------------------------------------------------------------------
# Admin
# ---------------------------------------------------------------------------

def render_admin(ctx: dict) -> str:
    promos = ctx.get("promos") or []
    promo_rows = "".join(
        f'<div class="account-row"><div><strong>{esc(p.get("code"))} · −{esc(p.get("percent"))}%</strong>'
        f'<small>До {esc(date_ru(p.get("expiresAt")))}</small></div><b>{esc(p.get("usedCount"))}/{esc(p.get("maxUses"))}</b></div>'
        for p in promos) or '<p>Промокодов пока нет.</p>'
    return f"""
<section class="view-content">
  <a class="back-link" href="/?view=tab&tab=profile">← Профиль</a>
  <div class="page-heading"><p class="eyebrow">ДОСТУП АДМИНИСТРАТОРА</p><h1>Панель администратора</h1>
  <p>Управление серверами готовится. Не добавляйте чужие подписки или ключи.</p></div>
  <section class="account-card">
    <h2>Серверы</h2>
    <p><strong>Не подключены.</strong> Приложение пока не управляет VPN-нодами, не создаёт клиентские ключи и не проверяет их доступность.</p>
    <p>Для подключения потребуется настроить сервер и проверить управление через его API.</p>
  </section>
  <section class="account-card">
    <h2>Промокоды на скидку</h2>
    <p>Скидка на все тарифы. Время отсчитывается с создания кода. Один пользователь может активировать код один раз; скидки не складываются.</p>
    <form onsubmit="event.preventDefault(); submitForm(this, '/api/admin/discount-promos', 'Промокод создан.')">
      <label class="field-label">Промокод<input name="code" maxlength="40" placeholder="SALE10" autocomplete="off"/></label>
      <label class="field-label">Скидка, %<input type="number" name="percent" min="1" max="99" value="10"/></label>
      <label class="field-label">Срок после создания, часов<input type="number" name="hours" min="1" max="8760" value="24"/></label>
      <label class="field-label">Количество активаций<input type="number" name="maxUses" min="1" max="1000000" value="100"/></label>
      <button type="submit" class="button button-primary full-width">Создать промокод</button>
    </form>
    <h3>Созданные промокоды</h3>
    {promo_rows}
  </section>
</section>"""


def jsonstr(value: str) -> str:
    import json
    return json.dumps(value)
