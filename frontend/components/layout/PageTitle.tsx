/**
 * The one writer of the browser title: page, project, prumo, the most particular first, so that
 * tabs side by side can be told apart. Mounted once, above every route; it reads the address and
 * the shared project list, as the breadcrumb does.
 */
import {useEffect} from 'react';
import {matchPath, useLocation} from 'react-router';
import {sectionTitle} from '@/components/layout/sectionViews';
import {useProjectsQuery} from '@/hooks/useProjectsQuery';
import {useShellLocation} from '@/hooks/useShellLocation';
import {t} from '@/lib/copy';
import {RESET_PASSWORD_PATH} from '@/lib/routes';

/** The pages that are not sections of a project. */
const PAGES: {path: string; caseSensitive?: boolean; title: string}[] = [
  {path: '/', title: t('layout', 'projects')},
  {path: '/settings', title: t('layout', 'settings')},
  {path: '/auth', title: t('auth', 'signIn')},
  {path: RESET_PASSWORD_PATH, title: t('auth', 'newPasswordTitle')},
  {path: '/oauth/consent', caseSensitive: true, title: t('oauthConsent', 'pageTitle')},
  {path: '/projects/:projectId/extraction/:articleId', title: t('layout', 'navDataExtraction')},
  {
    path: '/projects/:projectId/articles/:articleId/quality-assessment/:templateId',
    title: t('layout', 'navQualityAssessment'),
  },
];

export function PageTitle() {
  const {pathname, search} = useLocation();
  const {projectId, activeSection} = useShellLocation();
  const {data: projects} = useProjectsQuery();

  const page = PAGES.find(({path, caseSensitive}) => matchPath({path, caseSensitive}, pathname));
  const isProjectPage = activeSection !== null && matchPath('/projects/:projectId', pathname) !== null;
  const name = page?.title ?? (isProjectPage ? sectionTitle(activeSection, new URLSearchParams(search)) : undefined);
  const project = name && projects?.find(({id}) => id === projectId)?.name;
  const title = [name ?? t('pages', 'notFoundMessage'), project, t('layout', 'appName')].filter(Boolean).join(' · ');

  useEffect(() => {
    document.title = title;
  }, [title]);

  return null;
}
