import { useLocation } from 'react-router-dom';
import { NAV, CURRENT_PHASE } from '../lib/nav';
import { Panel, StatusNote } from '../components/ui';

export default function ComingSoon() {
  const { pathname } = useLocation();
  const item = NAV.find((n) => n.path === pathname);
  return (
    <div><h1 className="mb-6 text-2xl font-bold">{item?.label ?? 'Not found'}</h1>
      <Panel>
        <StatusNote status="not_implemented" note={item
          ? `${item.label} is planned for Phase ${item.phase}. The platform is currently at Phase ${CURRENT_PHASE}; no placeholder data is shown for modules that are not built yet.`
          : 'This page does not exist.'} />
      </Panel>
    </div>
  );
}
