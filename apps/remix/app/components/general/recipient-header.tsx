import { lazy, Suspense } from 'react';

const Header = lazy(() => import('./app-header').then((m) => ({ default: m.Header })));

export const RecipientHeader = () => (
  <Suspense fallback={null}>
    <Header />
  </Suspense>
);
