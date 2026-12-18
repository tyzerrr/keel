import type {
  APIResponse,
  Expect,
  TestType,
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
} from '@playwright/test';

export interface QaSession {
  readonly tenantId: string;
  readonly role: string;
  readonly userId?: string;
}

export interface QaHelper {
  loginAs(session: QaSession): Promise<void>;
  resetAndSeed(scenario?: string): Promise<Record<string, unknown>>;
  apiRequest(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    options?: {
      session?: QaSession;
      data?: unknown;
    },
  ): Promise<APIResponse>;
  allowServerErrors(count?: number): void;
}

export function createKeelTest(
  base: TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >,
  expect: Expect,
) {
  return base.extend<{ qa: QaHelper }>({
    qa: async ({ page, context, request, baseURL }, use) => {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const serverErrors: string[] = [];
      let allowedServerErrorCount = 0;

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });

      page.on('pageerror', (err) => {
        pageErrors.push(`${err.name}: ${err.message}`);
      });

      page.on('response', (res) => {
        if (res.status() >= 500) {
          serverErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
        }
      });

      const apiBaseUrl = process.env.KEEL_API_URL ?? 'http://127.0.0.1:3001';
      let currentSession: QaSession = {
        tenantId: 'tenant-a',
        role: 'admin',
        userId: 'user-admin-a',
      };

      const qa: QaHelper = {
        async loginAs(session: QaSession) {
          currentSession = {
            tenantId: session.tenantId,
            role: session.role,
            userId: session.userId ?? `user-${session.role}-${session.tenantId}`,
          };
          const targetUrl = baseURL ?? 'http://127.0.0.1:5173';
          const parsed = new URL(targetUrl);
          await context.addCookies([
            {
              name: 'keel_qa_tenant',
              value: currentSession.tenantId,
              domain: parsed.hostname,
              path: '/',
            },
            {
              name: 'keel_qa_role',
              value: currentSession.role,
              domain: parsed.hostname,
              path: '/',
            },
            {
              name: 'keel_qa_user',
              value: currentSession.userId ?? 'qa-user',
              domain: parsed.hostname,
              path: '/',
            },
          ]);
        },

        async resetAndSeed(scenario = 'default') {
          const res = await request.post(`${apiBaseUrl}/__qa/reset`, {
            data: { scenario },
          });
          expect(res.ok(), `QA reset failed: ${res.status()} ${await res.text()}`).toBe(true);
          return (await res.json()) as Record<string, unknown>;
        },

        async apiRequest(method, path, options) {
          const session = options?.session ?? currentSession;
          const url = path.startsWith('http') ? path : `${apiBaseUrl}${path}`;
          return request.fetch(url, {
            method,
            data: options?.data,
            headers: {
              'x-keel-tenant-id': session.tenantId,
              'x-keel-role': session.role,
              'x-keel-user-id': session.userId ?? `user-${session.role}-${session.tenantId}`,
            },
          });
        },

        allowServerErrors(count = 1) {
          allowedServerErrorCount += count;
        },
      };

      await use(qa);

      expect(
        pageErrors,
        `Uncaught page errors detected:\n${pageErrors.join('\n')}`,
      ).toEqual([]);
      expect(
        consoleErrors,
        `Console errors detected:\n${consoleErrors.join('\n')}`,
      ).toEqual([]);
      expect(
        serverErrors.length,
        `Unexpected 5xx API responses detected:\n${serverErrors.join('\n')}`,
      ).toBeLessThanOrEqual(allowedServerErrorCount);
    },
  });
}
