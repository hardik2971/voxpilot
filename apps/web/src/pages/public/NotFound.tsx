import { Link } from 'react-router-dom';
import { ArrowLeft, LayoutDashboard } from 'lucide-react';
import { Button, LogoMark } from '../../components/ui';
import { useAuth } from '../../lib/auth';

export default function NotFoundPage(_props: Record<string, unknown>) {
  const { user } = useAuth();
  return (
    <div className="flex min-h-[70vh] flex-col items-center justify-center px-4 py-20 text-center">
      <div className="relative">
        <div className="absolute inset-0 rounded-full bg-brand-400/30 blur-2xl" />
        <LogoMark size={72} className="relative" />
      </div>
      <div className="mt-6 font-display text-7xl font-extrabold tracking-tight text-ink-950">
        4<span className="vp-gradient-text">0</span>4
      </div>
      <h1 className="mt-2 text-xl font-semibold text-ink-900">This line seems to be disconnected</h1>
      <p className="mt-2 max-w-md text-ink-500">The page you’re looking for doesn’t exist or may have moved.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link to="/">
          <Button variant="outline" icon={ArrowLeft}>
            Back to home
          </Button>
        </Link>
        {user && (
          <Link to="/app">
            <Button icon={LayoutDashboard}>Go to dashboard</Button>
          </Link>
        )}
      </div>
    </div>
  );
}
