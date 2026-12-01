"use client";

import { AdminPromos } from "@/components/admin-promos";

export function AdminPanel({ onBack }: { onBack: () => void }) {
  return (
    <section className="view-content">
      <button className="back-link" onClick={onBack}>← Профиль</button>
      <div className="page-heading">
        <p className="eyebrow">ДОСТУП АДМИНИСТРАТОРА</p>
        <h1>Панель администратора</h1>
        <p>Управление собственными VPN-серверами готовится. Не добавляйте чужие подписки или ключи.</p>
      </div>
      <section className="account-card">
        <h2>Серверы H1Cloud</h2>
        <p><strong>Не подключены.</strong> Приложение пока не управляет VPN-нодами, не создаёт клиентские ключи и не проверяет их доступность.</p>
        <p>Для подключения потребуется выбрать панель при заказе, настроить тестовый сервер и проверить управление через её API. Инструкция и ограничения — в файле docs/H1CLOUD_SETUP.md.</p>
        <p>Демо-подписки не дают VPN-доступ. Не продавайте их клиентам.</p>
      </section>
      <AdminPromos />
    </section>
  );
}
