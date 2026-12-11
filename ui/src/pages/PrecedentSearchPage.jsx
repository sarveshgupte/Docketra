import React from 'react';
import { useParams } from 'react-router-dom';
import { PlatformShell } from '../components/platform/PlatformShell';
import { PrecedentSearchPanel } from '../components/precedents/PrecedentSearchPanel';
import { useAuth } from '../hooks/useAuth';
import { hasFirmRoleAtLeast, normalizeFirmRole } from '../utils/roleHierarchy';

export const PrecedentSearchPage = () => {
  const { firmSlug } = useParams();
  const { user } = useAuth();
  const firmId = user?.firmId || user?.firm?.id || firmSlug || '';
  const isAdmin = hasFirmRoleAtLeast(normalizeFirmRole(user?.role), 'ADMIN');

  return (
    <PlatformShell
      title="Precedent Search"
      subtitle="Citation-backed precedent search powered by your firm’s Google Drive repository."
    >
      <div className="max-w-7xl mx-auto px-1 sm:px-2 py-2">
        <PrecedentSearchPanel firmId={firmId} isAdmin={isAdmin} />
      </div>
    </PlatformShell>
  );
};

export default PrecedentSearchPage;
