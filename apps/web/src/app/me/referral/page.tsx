import { LearningShell } from "../../../components/learning/learning-shell";
import { MyReferral } from "./my-referral";

export const metadata = {
  title: "Приглашай друзей",
  robots: { index: false, follow: false }
};

export default function MyReferralPage() {
  return (
    <LearningShell>
      <MyReferral />
    </LearningShell>
  );
}
