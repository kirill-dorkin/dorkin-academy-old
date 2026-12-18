import { notFound } from "next/navigation";
import { uuidSchema } from "@platform/contracts";
import { StudioShell } from "../../../../components/studio/studio-shell";
import { ReferralManager } from "../../../../components/studio/referral-manager";

export const metadata = {
  title: "Реферальная программа · Studio",
  robots: { index: false, follow: false }
};

export default async function Page({
  params
}: {
  params: Promise<{ organizationId: string }>;
}) {
  const { organizationId } = await params;
  if (!uuidSchema.safeParse(organizationId).success) notFound();

  return (
    <StudioShell>
      <ReferralManager key={organizationId} organizationId={organizationId} />
    </StudioShell>
  );
}
