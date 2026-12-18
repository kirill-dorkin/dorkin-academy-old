"use client";

import {
  clientOperatorReferralPayoutsSchema,
  clientOperatorReferralProgramSchema
} from "@platform/contracts/client";
import { Alert, Button, Field, Heading, Input, Text } from "@platform/ui";
import { useCallback, useEffect, useState, type SubmitEvent } from "react";

import { browserApiRequest } from "../../lib/public-api";
import { formatSom } from "../../lib/referral";
import { StudioError, errorMessage, studioRequest } from "./studio-api";

type Payout = ReturnType<
  typeof clientOperatorReferralPayoutsSchema.parse
>["payouts"][number];

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "medium",
  timeStyle: "short"
});

function failure(error: unknown): string {
  if (error instanceof StudioError && error.status === 403)
    return "Выплаты видят только владелец и администраторы организации.";
  return errorMessage(error);
}

const som = (minor: number) => String(Math.round(minor / 100));

/** The referral program terms and the payout queue of one Organization (ADR-0088). */
export function ReferralManager({
  organizationId
}: {
  organizationId: string;
}) {
  const base = `/v1/organizations/${organizationId}/referral`;
  const [loaded, setLoaded] = useState(false);
  const [active, setActive] = useState(true);
  const [commission, setCommission] = useState("500");
  const [months, setMonths] = useState("12");
  const [hold, setHold] = useState("14");
  const [minimum, setMinimum] = useState("1000");
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const program = clientOperatorReferralProgramSchema.parse(
      await studioRequest(`organizations/${organizationId}/referral/program`)
    ).program;
    if (program) {
      setActive(program.active);
      setCommission(som(program.commissionMinor));
      setMonths(String(program.maxPaidMonths));
      setHold(String(program.holdDays));
      setMinimum(som(program.minPayoutMinor));
    }
    setPayouts(
      clientOperatorReferralPayoutsSchema.parse(
        await studioRequest(
          `organizations/${organizationId}/referral/payouts?status=requested`
        )
      ).payouts
    );
  }, [organizationId]);

  useEffect(() => {
    let cancelled = false;
    async function initial() {
      try {
        await load();
      } catch (e) {
        if (!cancelled) setError(failure(e));
      }
      if (!cancelled) setLoaded(true);
    }
    void initial();
    return () => {
      cancelled = true;
    };
  }, [load]);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await browserApiRequest(`${base}/program`, {
        method: "PUT",
        body: JSON.stringify({
          active,
          commissionMinor: Math.round(Number(commission) * 100),
          currency: "KGS",
          maxPaidMonths: Number(months),
          holdDays: Number(hold),
          minPayoutMinor: Math.round(Number(minimum) * 100)
        })
      });
      if (!response.ok) throw new Error("Проверьте числа и права доступа.");
      setNotice("Условия сохранены. Они действуют для новых оплат.");
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }

  async function resolve(id: string, outcome: "paid" | "rejected") {
    if (
      !window.confirm(
        outcome === "paid"
          ? "Деньги уже отправлены? Заявка будет отмечена как выплаченная."
          : "Отклонить заявку? Сумма вернётся на баланс человека."
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await studioRequest(
        `organizations/${organizationId}/referral/payouts/${id}/resolve`,
        { outcome }
      );
      await load();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="referral-title">
      <Heading level={1} id="referral-title">
        Реферальная программа
      </Heading>
      {error && <Alert tone="danger">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {!loaded && !error && <Text muted>Загружаем…</Text>}
      {loaded && (
        <>
          <form onSubmit={(event) => void save(event)}>
            <label>
              <input
                type="checkbox"
                checked={active}
                onChange={(event) => setActive(event.target.checked)}
              />{" "}
              Программа включена
            </label>
            <Field htmlFor="ref-commission" label="Награда за оплату, сом">
              <Input
                id="ref-commission"
                type="number"
                min={1}
                required
                value={commission}
                onChange={(event) => setCommission(event.target.value)}
              />
            </Field>
            <Field
              htmlFor="ref-months"
              label="Сколько оплат одного друга приносят награду"
              hint="12 — первые 12 месяцев. 1 — только первая оплата."
            >
              <Input
                id="ref-months"
                type="number"
                min={1}
                max={120}
                required
                value={months}
                onChange={(event) => setMonths(event.target.value)}
              />
            </Field>
            <Field
              htmlFor="ref-hold"
              label="Дней до того, как награду можно вывести"
              hint="За это время платёж могут вернуть."
            >
              <Input
                id="ref-hold"
                type="number"
                min={0}
                max={90}
                required
                value={hold}
                onChange={(event) => setHold(event.target.value)}
              />
            </Field>
            <Field htmlFor="ref-min" label="Минимальная сумма вывода, сом">
              <Input
                id="ref-min"
                type="number"
                min={1}
                required
                value={minimum}
                onChange={(event) => setMinimum(event.target.value)}
              />
            </Field>
            <Button type="submit" loading={busy}>
              Сохранить условия
            </Button>
          </form>

          <Heading level={2}>Заявки на вывод</Heading>
          {payouts.length === 0 && <Text muted>Ждущих заявок нет.</Text>}
          {payouts.map((payout) => (
            <div key={payout.id}>
              <Text>
                <strong>{formatSom(payout.amountMinor)}</strong> ·{" "}
                {dateFormat.format(new Date(payout.createdAt))}
              </Text>
              <Text>Реквизиты: {payout.details}</Text>
              <Button
                disabled={busy}
                onClick={() => void resolve(payout.id, "paid")}
              >
                Выплачено
              </Button>{" "}
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void resolve(payout.id, "rejected")}
              >
                Отклонить
              </Button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
