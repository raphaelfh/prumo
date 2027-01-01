import {Component, ErrorInfo, ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {AlertTriangle, Home, RefreshCw} from 'lucide-react';
import {toast} from 'sonner';
import {errorTracker} from '@/services/errorTracking';
import {t} from '@/lib/copy';

interface ErrorBoundaryState {
  hasError: boolean;
  errorId: string;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  context?: string; // Context where the error occurred (e.g. "PDF Viewer", "Assessment")
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorId: '',
    };
  }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorId: `error-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Capture the error in errorTracker for centralized observability
    errorTracker.captureError(error, {
      component: this.props.context || 'ErrorBoundary',
      metadata: {
        componentStack: errorInfo.componentStack,
        errorId: this.state.errorId,
        timestamp: new Date().toISOString(),
      },
    });

    // Log the error to the console for development (kept for debugging)
    if (import.meta.env.DEV) {
      console.error(`[ErrorBoundary${this.props.context ? ` - ${this.props.context}` : ''}]`, {
        error: error.message,
        stack: error.stack,
        componentStack: errorInfo.componentStack,
        errorId: this.state.errorId,
        timestamp: new Date().toISOString(),
      });
    }

    // Error toast for immediate feedback
      toast.error(
          t('common', 'errorBoundaryToastTitle') + (this.props.context ? t('common', 'errorBoundaryToastContext').replace('{{context}}', this.props.context) : ''),
          {description: t('common', 'errorBoundaryToastDesc'), duration: 5000}
      );
  }

  handleReload = () => {
    window.location.reload();
  };

  handleReset = () => {
    this.setState({
      hasError: false,
      errorId: '',
    });
  };

  handleGoHome = () => {
    window.location.href = '/';
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[400px] flex items-center justify-center p-4">
          <Card className="w-full max-w-md">
            <CardHeader className="text-center">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
                <AlertTriangle className="h-6 w-6 text-destructive" />
              </div>
                <CardTitle className="text-xl">{t('common', 'errorBoundaryTitle')}</CardTitle>
              <CardDescription>
                  {this.props.context
                      ? t('common', 'errorBoundaryDescContext').replace('{{context}}', this.props.context)
                      : t('common', 'errorBoundaryDescApp')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {/* Actions */}
              <div className="flex flex-col gap-2">
                <Button onClick={this.handleReset} className="w-full">
                  <RefreshCw className="mr-2 h-4 w-4" />
                    {t('common', 'errorBoundaryTryAgain')}
                </Button>
                <Button onClick={this.handleReload} variant="outline" className="w-full">
                  <RefreshCw className="mr-2 h-4 w-4" />
                    {t('common', 'errorBoundaryReloadPage')}
                </Button>
                <Button onClick={this.handleGoHome} variant="ghost" className="w-full">
                  <Home className="mr-2 h-4 w-4" />
                    {t('common', 'errorBoundaryGoHome')}
                </Button>
              </div>

                {/* Support information */}
              <div className="text-center text-xs text-muted-foreground">
                  {t('common', 'errorBoundarySupportMessage')}
                <br />
                  {t('common', 'errorBoundaryErrorIdFooter')} {this.state.errorId}
              </div>
            </CardContent>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}
