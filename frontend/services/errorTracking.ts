/**
 * Reports the errors the error boundary catches to the browser console.
 */

interface ErrorContext {
  userId?: string;
  projectId?: string;
  articleId?: string;
  component?: string;
  action?: string;
  metadata?: Record<string, any>;
}

interface ErrorReport {
  id: string;
  message: string;
  stack?: string;
  context: ErrorContext;
  timestamp: string;
  userAgent: string;
  url: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
}

class ErrorTrackingService {
  private isDevelopment = import.meta.env.DEV;

  /**
   * Logs an error report and returns its id
   */
  captureError(error: Error, context: ErrorContext = {}): string {
    const errorId = this.generateErrorId();
    
    const errorReport: ErrorReport = {
      id: errorId,
      message: error.message,
      stack: error.stack,
      context: {
        ...context,
        component: context.component || 'Unknown',
      },
      timestamp: new Date().toISOString(),
      userAgent: navigator.userAgent,
      url: window.location.href,
      severity: this.determineSeverity(error, context),
    };

    if (this.isDevelopment) {
      console.group(`🚨 Error Captured: ${errorId}`);
      console.error('Error:', error);
        console.warn('Context:', context);
        console.warn('Report:', errorReport);
      console.groupEnd();
    } else {
      console.error('Error report:', errorReport);
    }

    return errorId;
  }

  private generateErrorId(): string {
    return `error-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  private determineSeverity(error: Error, context: ErrorContext): ErrorReport['severity'] {
      // Logic to determine severity from error and context
    if (error.message.includes('Network') || error.message.includes('fetch')) {
      return 'medium';
    }
    
    if (error.message.includes('Authentication') || error.message.includes('Unauthorized')) {
      return 'high';
    }
    
    if (context.component?.includes('PDF') || context.component?.includes('Assessment')) {
      return 'high';
    }
    
    return 'medium';
  }
}

// Singleton instance
export const errorTracker = new ErrorTrackingService();
