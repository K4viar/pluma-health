import {
  CalendarClock,
  CheckCircle2,
  FileText,
  FlaskConical,
  ScrollText,
  Users,
} from "lucide-react";
import { Panel } from "../../components/ui/primitives";
import type { getDashboard } from "../../lib/api";

export function DashboardStats({
  stats,
}: {
  stats: Awaited<ReturnType<typeof getDashboard>>["stats"] | undefined;
}) {
  return (
    <div className="grid grid-cols-3 gap-2 xl:grid-cols-6">
      <Stat icon={<Users size={14} />} label="Pacientes" value={stats?.totalPatients ?? 0} />
      <Stat icon={<CalendarClock size={14} />} label="Hoje" value={stats?.todayAppointments ?? 0} />
      <Stat icon={<FileText size={14} />} label="Receitas" value={stats?.totalPrescriptions ?? 0} />
      <Stat
        icon={<FlaskConical size={14} />}
        label="Exames"
        value={stats?.totalExamRequests ?? 0}
      />
      <Stat
        icon={<ScrollText size={14} />}
        label="Atestados"
        value={stats?.totalMedicalCertificates ?? 0}
      />
      <Stat
        icon={<CheckCircle2 size={14} />}
        label="Consultas"
        value={stats?.totalConsultations ?? 0}
      />
    </div>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <Panel className="px-2.5 py-2 md:px-3 md:py-2.5">
      <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-clinical-muted">
        <span className="truncate">{label}</span>
        <span className="shrink-0 text-clinical-primary">{icon}</span>
      </div>
      <div className="mt-1 font-mono text-lg leading-tight font-medium tracking-tight text-clinical-text tabular-nums md:text-xl">
        {value}
      </div>
    </Panel>
  );
}
