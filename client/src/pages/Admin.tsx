import { DepartmentSelect } from '../components/Assign';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { ErrorBox, Panel, Skeleton } from '../components/ui';

const ROLES = ['org_admin', 'infrastructure_manager', 'field_inspector', 'data_analyst', 'viewer'];
type U = { department?: { id: string; name: string; code: string } | null; id: string; name: string; email: string; role: string; isActive: boolean; lastLoginAt?: string };

export default function Admin() {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const canManage = hasPerm(me, 'users:manage');
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ['users'], queryFn: () => api<{ users: U[] }>('/users') });
  const patch = useMutation({ mutationFn: ({ id, ...b }: { id: string; role?: string; isActive?: boolean; departmentId?: string | null }) => api(`/users/${id}`, { method: 'PATCH', body: b }), onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }) });

  return (
    <div className="space-y-6"><h1 className="text-2xl font-bold">Admin Settings</h1>
      <Panel title="Users & roles">
        {isLoading ? <Skeleton className="h-40" /> : error ? <ErrorBox message={(error as Error).message} onRetry={() => refetch()} /> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead className="muted text-xs uppercase"><tr><th className="py-2">User</th><th>Role</th><th>Department</th><th>Status</th><th>Last login</th></tr></thead>
            <tbody>{data!.users.map((u) => (
              <tr key={u.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-2.5"><div className="font-medium">{u.name}</div><div className="muted text-xs">{u.email}</div></td>
                <td>{canManage && u.id !== me?.id && u.role !== 'super_admin' ? (
                  <select aria-label={`Role for ${u.email}`} className="input !w-auto !py-1" value={u.role} onChange={(e) => patch.mutate({ id: u.id, role: e.target.value })}>
                    {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}</select>) : u.role.replace(/_/g, ' ')}</td>
                <td>{canManage && u.id !== me?.id && u.role !== 'super_admin' ? <DepartmentSelect className="!h-8 !w-40 !py-0 text-xs" empty="No department" value={u.department?.id ?? ''} onChange={(v) => patch.mutate({ id: u.id, departmentId: v || null })} /> : (u.department?.name ?? '—')}</td>
                <td>{canManage && u.id !== me?.id && u.role !== 'super_admin' ? <button className="btn btn-ghost !py-1" onClick={() => patch.mutate({ id: u.id, isActive: !u.isActive })}>{u.isActive ? 'Active · Deactivate' : 'Inactive · Activate'}</button> : u.isActive ? 'Active' : 'Inactive'}</td>
                <td className="muted text-xs">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</td></tr>))}</tbody></table></div>)}
        {patch.error && <p role="alert" className="mt-3 text-sm text-red-500">{(patch.error as Error).message}</p>}
      </Panel>
    </div>
  );
}
