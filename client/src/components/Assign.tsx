import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';

export type Dept = { _id: string; name: string; code: string; description?: string; categories: string[]; head?: { _id: string; name: string } | null; email?: string; phone?: string; isActive: boolean; members: number; openIncidents: number; activeOrders: number; overdueOrders: number };
export const useDepartments = () => useQuery({ queryKey: ['departments'], queryFn: () => api<{ items: Dept[] }>('/departments'), staleTime: 30_000 });
export const useAssignees = (departmentId?: string) => useQuery({ queryKey: ['assignees', departmentId ?? ''], queryFn: () => api<{ items: { id: string; name: string; role: string; department: string | null }[] }>(`/departments/assignees${departmentId ? `?departmentId=${departmentId}` : ''}`), staleTime: 30_000 });

type P = { value: string; onChange: (v: string) => void; className?: string; empty?: string };
export function DepartmentSelect({ value, onChange, className = '', empty = 'Auto-route by asset type' }: P) {
  const d = useDepartments();
  return <select className={`input ${className}`} aria-label="Department" value={value} onChange={(e) => onChange(e.target.value)}><option value="">{empty}</option>{d.data?.items.filter((x) => x.isActive).map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}</select>;
}
export function AssigneeSelect({ value, onChange, departmentId, className = '', empty = 'Unassigned' }: P & { departmentId?: string }) {
  const a = useAssignees(departmentId);
  return <select className={`input ${className}`} aria-label="Assignee" value={value} onChange={(e) => onChange(e.target.value)}><option value="">{empty}</option>{a.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.role.replace(/_/g, ' ')}</option>)}</select>;
}
