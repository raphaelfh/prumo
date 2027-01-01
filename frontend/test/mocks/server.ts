/**
 * Mock Service Worker server setup for testing
 */

import {setupServer} from 'msw/node';
import {http, HttpResponse} from 'msw';

// Mock handlers for Supabase API
const handlers = [
  // Mock auth endpoint
  http.post('*/auth/v1/token', () => {
    return HttpResponse.json({
      access_token: 'mock-token',
      user: {
        id: '00000000-0000-0000-0000-000000000001',
        email: 'test@example.com'
      }
    });
  }),

  // No app connected: the protocol header reads this for every manager.
  http.get('*/api/v1/me/oauth-connections', () => HttpResponse.json({ok: true, data: []})),

  // Nobody invited the person: the Projects page asks.
  http.get('*/api/v1/invitations', () => HttpResponse.json({ok: true, data: []})),

  // No search strategy: the protocol's document reads it to say whether the text is the same.
  http.get('*/api/v1/projects/:projectId/search-strategy', () =>
    HttpResponse.json({ok: true, data: {strategy: null, concepts: [], keywords: [], can_review: true}}),
  ),

  // An API that does not sort the records for the person: neither the home nor Setup says a word of it.
  http.get('*/api/v1/projects/:projectId/screening/order', () =>
    HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'Not Found'}}, {status: 404}),
  ),

  // An API without key terms: the texts have no marks, the home no row, and no message says so.
  ...['screening/assignments/:assignmentId', 'projects/:projectId/screening'].map((address) =>
    http.get(`*/api/v1/${address}/terms`, () =>
      HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'Not Found'}}, {status: 404}),
    ),
  ),
  // Nor their suggestions.
  ...['screening/assignments/:assignmentId', 'projects/:projectId/screening'].map((address) =>
    http.get(`*/api/v1/${address}/term-suggestions`, () =>
      HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'Not Found'}}, {status: 404}),
    ),
  ),

  // Mock database queries
  http.get('*/rest/v1/*', () => {
    return HttpResponse.json([]);
  }),

  http.post('*/rest/v1/*', () => {
    return HttpResponse.json({
      id: 'mock-id',
      created_at: new Date().toISOString()
    });
  }),
];

export const server = setupServer(...handlers);