"use client";
import { clientOwnReferralSchema } from "@platform/contracts/client";
import {
  Alert,
  Badge,
  Button,
  Field,
  Input,
  Stack,
  Surface,
  Text,
  buttonClass
} from "@platform/ui";
import Link from "next/link";
import { useState, type SubmitEvent } from "react";

import { LearningLoading } from "../../../components/learning/learning-loading";
import { LearningPageHeading } from "../../../components/learning/learning-page-heading";
import { useApiResource } from "../../../lib/hooks/api-resource";
import { learningLoginUrl } from "../../../lib/learning-return-to";
import { browserApiRequest } from "../../../lib/public-api";
import { HOME_ORGANIZATION_SLUG } from "../../../lib/public-learning-routes";
import { formatSom, referralLink } from "../../../lib/referral";
import { formatDate } from "../../../lib/subscription-format";

const STATUS = {
  requested: { label: "Ждёт выплаты", tone: "warning" },
  paid: { label: "Выплачено", tone: "success" },
  rejected: { label: "Отклонено", tone: "danger" }
} as const;

/** «Приглашай друзей»: the learner's link, balance and withdrawal requests (ADR-0088). */
export function MyReferral() {
  const path = `/v1/me/referral/${HOME_ORGANIZATION_SLUG}`;
  const [version, setVersion] = useState(0);
  const [resource] = useApiResource(path, clientOwnReferralSchema, version);
  const [amount, setAmount] = useState("");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const data = resource.status === "ready" ? resource.data : null;
  const program = data?.program ?? null;
  const open = data?.payouts.some((p) => p.status === "requested") ?? false;
  const link = data ? referralLink(window.location.origin, data.code) : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function withdraw(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const som = Number(amount);
    if (busy || !Number.isFinite(som) || som <= 0) return;
    setBusy(true);
    setError(null);
    try {
      const response = await browserApiRequest(`${path}/payouts`, {
        method: "POST",
        body: JSON.stringify({
          amountMinor: Math.round(som * 100),
          details: details.trim()
        })
      });
      if (response.status === 400)
        setError(
          "Сумма меньше минимальной или больше доступной. Проверьте цифры."
        );
      else if (response.status === 409)
        setError("Предыдущая заявка ещё не выплачена. Дождитесь её.");
      else if (!response.ok) setError("Не удалось отправить заявку.");
      else {
        setAmount("");
        setDetails("");
        setVersion((n) => n + 1);
      }
    } catch {
      setError("Не удалось отправить заявку. Проверьте соединение.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack>
      <LearningPageHeading
        eyebrow="Аккаунт"
        title="Приглашай друзей"
        description="Делитесь ссылкой: когда друг оплатит подписку, вы получите вознаграждение."
      />
      {resource.status === "loading" && (
        <LearningLoading>Загружаем…</LearningLoading>
      )}
      {resource.status === "anonymous" && (
        <Link className={buttonClass()} href={learningLoginUrl("/me/referral")}>
          Войти
        </Link>
      )}
      {resource.status === "error" && (
        <Alert tone="danger">Не удалось загрузить. Попробуйте позже.</Alert>
      )}
      {data && program === null && (
        <Alert tone="neutral">
          Программа приглашений пока не открыта. Ссылка уже готова и сохранит
          вас как пригласившего.
        </Alert>
      )}
      {data && (
        <>
          <Surface>
            <Stack>
              <Field htmlFor="referral-link" label="Ваша ссылка">
                <Input id="referral-link" readOnly value={link} />
              </Field>
              <Button variant="secondary" onClick={() => void copy()}>
                {copied ? "Скопировано" : "Скопировать ссылку"}
              </Button>
              {program && (
                <Text size="sm" muted>
                  Вы получаете {formatSom(program.commissionMinor)} с каждой
                  оплаты приглашённого, первые {program.maxPaidMonths} мес.
                  Деньги становятся доступны для вывода через {program.holdDays}{" "}
                  дн. после оплаты. Минимум для вывода —{" "}
                  {formatSom(program.minPayoutMinor)}.
                </Text>
              )}
            </Stack>
          </Surface>

          <Surface>
            <Stack>
              <Text>Приглашено: {data.stats.invited}</Text>
              <Text>Оплатили подписку: {data.stats.paying}</Text>
              <Text>Заработано: {formatSom(data.stats.earnedMinor)}</Text>
              <Text>Ждёт срока: {formatSom(data.stats.pendingMinor)}</Text>
              <Text>
                <strong>
                  Можно вывести: {formatSom(data.stats.availableMinor)}
                </strong>
              </Text>
              <Text>Уже выведено: {formatSom(data.stats.withdrawnMinor)}</Text>
            </Stack>
          </Surface>

          {program && (
            <Surface>
              <form onSubmit={(event) => void withdraw(event)}>
                <Stack>
                  <Text>Вывод денег</Text>
                  <Field htmlFor="referral-amount" label="Сумма, сом">
                    <Input
                      id="referral-amount"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      required
                      value={amount}
                      onChange={(event) => setAmount(event.target.value)}
                    />
                  </Field>
                  <Field
                    htmlFor="referral-details"
                    label="Куда перевести"
                    hint="Имя и номер телефона кошелька или карты. Видит только владелец школы."
                  >
                    <Input
                      id="referral-details"
                      required
                      minLength={4}
                      maxLength={200}
                      value={details}
                      onChange={(event) => setDetails(event.target.value)}
                    />
                  </Field>
                  {open && (
                    <Text size="sm" muted>
                      Есть заявка, которая ещё не выплачена. Новую можно подать
                      после неё.
                    </Text>
                  )}
                  {error && <Alert tone="danger">{error}</Alert>}
                  <Button
                    type="submit"
                    loading={busy}
                    disabled={
                      open || data.stats.availableMinor < program.minPayoutMinor
                    }
                  >
                    Запросить вывод
                  </Button>
                </Stack>
              </form>
            </Surface>
          )}

          {data.payouts.length > 0 && (
            <Surface>
              <Stack>
                <Text>Заявки на вывод</Text>
                {data.payouts.map((payout) => (
                  <Stack key={payout.id}>
                    <Text>
                      {formatSom(payout.amountMinor)} ·{" "}
                      {formatDate(payout.createdAt)}{" "}
                      <Badge tone={STATUS[payout.status].tone}>
                        {STATUS[payout.status].label}
                      </Badge>
                    </Text>
                    {payout.note && (
                      <Text size="sm" muted>
                        {payout.note}
                      </Text>
                    )}
                  </Stack>
                ))}
              </Stack>
            </Surface>
          )}
        </>
      )}
    </Stack>
  );
}
