import {Toaster} from "@/components/ui/toaster";
import {Toaster as Sonner} from "@/components/ui/sonner";
import {TooltipProvider} from "@/components/ui/tooltip";
import {QueryClientProvider} from "@tanstack/react-query";
import {BrowserRouter, Route, Routes, useParams} from "react-router";
import {lazy, Suspense} from "react";
import {AuthProvider} from "./contexts/AuthContext";
import {ProjectProvider} from "./contexts/ProjectContext";
import {SidebarProvider} from "./contexts/SidebarContext";
import {ThemeProvider} from "./contexts/ThemeContext";
import {SignInAgain} from "./components/auth/SignInAgain";
import {ProtectedRoute} from "./components/ProtectedRoute";
import {ErrorBoundary} from "./components/ErrorBoundary";
import {AppShell} from "./components/layout/AppShell";
import {EngineProblemDialog} from "./components/ai/EngineProblemDialog";
import {PageTitle} from "./components/layout/PageTitle";
import {LeaveGuardDialog} from "./components/layout/LeaveGuardDialog";
import {OldLinks} from "./components/navigation/OldLinks";
import {RunWorkspaceShell} from "@/components/runs/RunWorkspaceShell";
import {ShellSkeleton} from "@/components/layout/RouteSkeleton";
import {t} from "@/lib/copy";
import {RESET_PASSWORD_PATH} from "@/lib/routes";
import React from "react";
import {useGlobalShortcuts} from "./hooks/useGlobalShortcuts";
import {AppQueryClient, queryDefaultOptions} from "./lib/query-client";

const GlobalShortcuts: React.FC<{children: React.ReactNode}> = ({children}) => {
  useGlobalShortcuts();
  return <>{children}</>;
};

// Wraps a full-screen run page in the real app navigation sidebar (collapsed by
// default for focus). projectId comes from the route params.
const RunRoute: React.FC<{tab: "extraction" | "quality"; children: React.ReactNode}> = ({tab, children}) => {
  const {projectId} = useParams();
  return (
    <RunWorkspaceShell projectId={projectId ?? ""} activeTab={tab}>
      {children}
    </RunWorkspaceShell>
  );
};

// Lazy loading of routes for code splitting
const Auth = lazy(() => import("./pages/Auth"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const ProjectView = lazy(() => import("./pages/ProjectView"));
const ExtractionFullScreen = lazy(() => import("./pages/ExtractionFullScreen"));
const QualityAssessmentFullScreen = lazy(
  () => import("./pages/QualityAssessmentFullScreen"),
);
const UserSettings = lazy(() => import("./pages/UserSettings"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const OAuthConsent = lazy(() => import("./pages/OAuthConsent"));
const NotFound = lazy(() => import("./pages/NotFound"));

// Loading component for Suspense
const PageLoader = () => <ShellSkeleton />;

// QueryClient configured with optimized options
const queryClient = new AppQueryClient({defaultOptions: queryDefaultOptions});

const App = () => {
  return (
      <ErrorBoundary context={t('common', 'errorContextApp')}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
            <BrowserRouter>
                <ErrorBoundary context={t('common', 'errorContextAuth')}>
                <AuthProvider>
                  {/* Outside the Suspense: a page still loading would hold its effect back. */}
                  <PageTitle />
                  <Suspense fallback={<PageLoader />}>
                    <GlobalShortcuts>
                    <LeaveGuardDialog />
                    <SignInAgain />
                    <EngineProblemDialog />
                    <SidebarProvider>
                    <Routes>
                  <Route path="/auth" element={<Auth />} />
                        <Route path={RESET_PASSWORD_PATH} element={<ResetPassword/>}/>
                  <Route element={<OldLinks />}>
                    <Route
                      element={
                        <ProtectedRoute>
                          <AppShell />
                        </ProtectedRoute>
                      }
                    >
                      <Route
                        path="/"
                        element={
                          <ErrorBoundary context={t('common', 'errorContextDashboard')}>
                            <Dashboard />
                          </ErrorBoundary>
                        }
                      />
                      <Route
                        path="/projects/:projectId"
                        element={
                          <ErrorBoundary context={t('common', 'errorContextProjectView')}>
                            <ProjectProvider>
                              <ProjectView />
                            </ProjectProvider>
                          </ErrorBoundary>
                        }
                      />
                      <Route
                        path="/settings"
                        element={
                          <ErrorBoundary context={t('common', 'errorContextUserSettings')}>
                            <UserSettings />
                          </ErrorBoundary>
                        }
                      />
                    </Route>
                  </Route>
                  <Route
                    path="/projects/:projectId/extraction/:articleId"
                    element={
                      <ProtectedRoute>
                          <ErrorBoundary context={t('common', 'errorContextExtraction')}>
                          <RunRoute tab="extraction">
                            <ExtractionFullScreen />
                          </RunRoute>
                        </ErrorBoundary>
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/projects/:projectId/articles/:articleId/quality-assessment/:templateId"
                    element={
                      <ProtectedRoute>
                        <ErrorBoundary context={t('layout', 'navQualityAssessment')}>
                          <RunRoute tab="quality">
                            <QualityAssessmentFullScreen />
                          </RunRoute>
                        </ErrorBoundary>
                      </ProtectedRoute>
                    }
                  />
                  {/* Standalone page, outside AppShell. caseSensitive: only the exact
                      lowercase path, the one vercel.json's frame headers cover, renders it. */}
                  <Route
                    path="/oauth/consent"
                    caseSensitive
                    element={
                      <ProtectedRoute>
                        <ErrorBoundary context={t('oauthConsent', 'pageTitle')}>
                          <OAuthConsent />
                        </ErrorBoundary>
                      </ProtectedRoute>
                    }
                  />
                  {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                  <Route path="*" element={<NotFound />} />
                    </Routes>
                    </SidebarProvider>
                    </GlobalShortcuts>
                  </Suspense>
              </AuthProvider>
            </ErrorBoundary>
          </BrowserRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
};

export default App;
