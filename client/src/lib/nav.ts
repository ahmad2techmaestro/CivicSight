import { Cpu, LayoutDashboard, Radio, Map, Box, ScanSearch, ListChecks, MessageSquareText, Building2, Landmark, AlertTriangle, TrendingUp, Bot, BookOpenCheck, BarChart3, FileText, Wrench, Bell, Settings, Timer, Siren, ScrollText, type LucideIcon } from 'lucide-react';
export type NavItem = { path: string; label: string; icon: LucideIcon; phase: number; perm?: string };
// The ten product modules, in sidebar order. Every page belongs to exactly one.
export const MODULES = ['Smart Dashboard', 'Infrastructure Registry', 'GIS Command Center', 'AI Detection Studio', 'Real-Time Monitoring', 'Predictive Intelligence', 'AI Agent Center', 'Maintenance Center', 'Reports & Intelligence', 'Citizen & Department Portal', 'Administration'] as const;
export const MODULE_OF: Record<string, (typeof MODULES)[number]> = { '/devices': 'Real-Time Monitoring', '/': 'Smart Dashboard', '/infrastructure': 'Infrastructure Registry', '/map': 'GIS Command Center', '/twin': 'GIS Command Center', '/detection': 'AI Detection Studio', '/review': 'AI Detection Studio', '/live': 'Real-Time Monitoring', '/notifications': 'Real-Time Monitoring', '/predictive': 'Predictive Intelligence', '/agents': 'AI Agent Center', '/assistant': 'AI Agent Center', '/research': 'AI Agent Center', '/maintenance': 'Maintenance Center', '/sla': 'Maintenance Center', '/emergency': 'Maintenance Center', '/analytics': 'Reports & Intelligence', '/reports': 'Reports & Intelligence', '/incidents': 'Citizen & Department Portal', '/departments': 'Citizen & Department Portal', '/audit': 'Administration', '/admin': 'Administration' };
// `phase` = development phase in which the page becomes functional. Pages of later phases render an honest status screen.
export const NAV: NavItem[] = [
  { path: '/', label: 'Dashboard', icon: LayoutDashboard, phase: 1 },
  { path: '/live', label: 'Live Monitoring', icon: Radio, phase: 4 },
  { path: '/devices', label: 'Sensors & Devices', icon: Cpu, phase: 4 },
  { path: '/map', label: 'GIS Command Map', icon: Map, phase: 2 },
  { path: '/twin', label: 'Digital Twin', icon: Box, phase: 2 },
  { path: '/infrastructure', label: 'Infrastructure', icon: Building2, phase: 2 },
  { path: '/detection', label: 'AI Detection Studio', icon: ScanSearch, phase: 3 },
  { path: '/review', label: 'Review Queue', icon: ListChecks, phase: 3 },
  { path: '/incidents', label: 'Issues', icon: AlertTriangle, phase: 2 },
  { path: '/sla', label: 'SLA Monitoring', icon: Timer, phase: 8 },
  { path: '/emergency', label: 'Emergency Response', icon: Siren, phase: 8 },
  { path: '/predictive', label: 'Predictive Intelligence', icon: TrendingUp, phase: 6 },
  { path: '/agents', label: 'Agentic AI Center', icon: Bot, phase: 7 },
  { path: '/assistant', label: 'Assistant', icon: MessageSquareText, phase: 7 },
  { path: '/research', label: 'Research & Evidence', icon: BookOpenCheck, phase: 5 },
  { path: '/analytics', label: 'Analytics', icon: BarChart3, phase: 6 },
  { path: '/reports', label: 'Reports', icon: FileText, phase: 8 },
  { path: '/departments', label: 'Departments', icon: Landmark, phase: 1 },
  { path: '/maintenance', label: 'Work Orders', icon: Wrench, phase: 2 },
  { path: '/notifications', label: 'Notifications', icon: Bell, phase: 4 },
  { path: '/audit', label: 'Audit Trail', icon: ScrollText, phase: 8, perm: 'audit:read' },
  { path: '/admin', label: 'Admin Settings', icon: Settings, phase: 1, perm: 'users:read' },
];
export const CURRENT_PHASE = 8;

/** Icon for each module in the left rail. */
export const MODULE_ICON: Record<(typeof MODULES)[number], LucideIcon> = {
  'Smart Dashboard': LayoutDashboard, 'Infrastructure Registry': Building2, 'GIS Command Center': Map, 'AI Detection Studio': ScanSearch, 'Real-Time Monitoring': Radio,
  'Predictive Intelligence': TrendingUp, 'AI Agent Center': Bot, 'Maintenance Center': Wrench, 'Reports & Intelligence': BarChart3, 'Citizen & Department Portal': Landmark, 'Administration': Settings,
};
/** The nav item a pathname belongs to (longest prefix), so sub-routes keep their module active. */
export const navFor = (pathname: string) => [...NAV].sort((a, b) => b.path.length - a.path.length).find((n) => pathname === n.path || (n.path !== '/' && pathname.startsWith(n.path + '/')));
