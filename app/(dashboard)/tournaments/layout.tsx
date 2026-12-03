import { requireOwnerAdminRoute } from '@/lib/authz/box-route';
import PlanGate from '@/components/plan/PlanGate';

export default async function Layout({ children }: { children: React.ReactNode }) {
  await requireOwnerAdminRoute();
  return <PlanGate page="/tournaments">{children}</PlanGate>;
}
