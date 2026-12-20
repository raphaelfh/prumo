/**
 * Context for the open project.
 *
 * `activeTab` is derived from the URL on every render through the same
 * resolver the shell uses; it is not state and this provider never writes the
 * URL. Navigation is a URL write by the sidebar, the `G`+letter shortcuts and
 * run-screen exits, and the provider simply follows. Because it writes
 * nothing, it can wrap a child that redirects on mount without clobbering the
 * redirect. AppShell still must not consume this context (it renders above the
 * provider, which wraps ProjectView alone).
 */

import React, {createContext, ReactNode, useContext, useState} from 'react';
import {useSearchParams} from 'react-router';
import {t} from '@/lib/copy';
import {resolveProjectSection} from '@/lib/projectSection';
import type {SidebarTabId} from '@/components/layout/sidebarConfig';
import type {ProjectSummary} from '@/types/project';

export interface ProjectContextType {
  project: ProjectSummary | null;
  setProject: (project: ProjectSummary | null) => void;
  activeTab: SidebarTabId;
}

export const ProjectContext = createContext<ProjectContextType | undefined>(undefined);

interface ProjectProviderProps {
  children: ReactNode;
}

export const ProjectProvider: React.FC<ProjectProviderProps> = ({children}) => {
  const [searchParams] = useSearchParams();
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const activeTab = resolveProjectSection(searchParams);

  return (
    <ProjectContext.Provider value={{project, setProject, activeTab}}>
      {children}
    </ProjectContext.Provider>
  );
};

export const useProject = () => {
  const context = useContext(ProjectContext);
  if (context === undefined) {
    throw new Error(t('common', 'errors_useProject'));
  }
  return context;
};
