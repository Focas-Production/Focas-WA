import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteMessageTemplate,
  deleteMessageTemplateForRow,
  editMessageTemplate,
  submitMessageTemplate,
} from './meta-api';

// We mock fetch and assert on the request URL/method/body — these
// helpers have no validation of their own (they trust the validators
// upstream), so the contract we care about is the exact wire shape.

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('submitMessageTemplate', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(
      okResponse({ id: '123', status: 'PENDING', category: 'UTILITY' }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs to /{wabaId}/message_templates with the payload as JSON', async () => {
    const result = await submitMessageTemplate({
      wabaId: 'WABA1',
      accessToken: 'tok',
      payload: {
        name: 't',
        category: 'UTILITY',
        language: 'en_US',
        components: [{ type: 'BODY', text: 'hi' }],
      },
    });
    expect(result).toEqual({ id: '123', status: 'PENDING', category: 'UTILITY' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/WABA1/message_templates');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({
      name: 't',
      category: 'UTILITY',
      language: 'en_US',
      components: [{ type: 'BODY', text: 'hi' }],
    });
  });

  it('throws Meta\'s error message on non-OK responses', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(429, {
        error: { message: 'Rate limit (#80007).' },
      }),
    );
    await expect(
      submitMessageTemplate({
        wabaId: 'W',
        accessToken: 't',
        payload: {
          name: 'n',
          category: 'UTILITY',
          language: 'en_US',
          components: [],
        },
      }),
    ).rejects.toThrow(/Rate limit/);
  });

  it('throws if Meta accepts but returns no id (data integrity guard)', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'PENDING' }));
    await expect(
      submitMessageTemplate({
        wabaId: 'W',
        accessToken: 't',
        payload: {
          name: 'n',
          category: 'UTILITY',
          language: 'en_US',
          components: [],
        },
      }),
    ).rejects.toThrow(/no id/);
  });
});

describe('editMessageTemplate', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(okResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs to /{templateId} with only `components` in the body by default', async () => {
    await editMessageTemplate({
      metaTemplateId: 'TMPL_42',
      accessToken: 'tok',
      components: [{ type: 'BODY', text: 'new body' }],
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/TMPL_42');
    expect(url).not.toContain('message_templates');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      components: [{ type: 'BODY', text: 'new body' }],
    });
  });

  it('includes `category` when provided', async () => {
    await editMessageTemplate({
      metaTemplateId: 'TMPL_42',
      accessToken: 'tok',
      components: [{ type: 'BODY', text: 'x' }],
      category: 'MARKETING',
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      components: [{ type: 'BODY', text: 'x' }],
      category: 'MARKETING',
    });
  });

  it('returns success:true on Meta success', async () => {
    expect(
      await editMessageTemplate({
        metaTemplateId: 'T',
        accessToken: 't',
        components: [],
      }),
    ).toEqual({ success: true });
  });

  it('treats { success: false } as failure', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ success: false }));
    expect(
      await editMessageTemplate({
        metaTemplateId: 'T',
        accessToken: 't',
        components: [],
      }),
    ).toEqual({ success: false });
  });
});

describe('deleteMessageTemplate', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(okResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('DELETEs with name only when no metaTemplateId is given', async () => {
    await deleteMessageTemplate({
      wabaId: 'W',
      accessToken: 't',
      name: 'order_confirmation',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/W/message_templates');
    expect(url).toContain('name=order_confirmation');
    expect(url).not.toContain('hsm_id');
    expect(init.method).toBe('DELETE');
  });

  it('scopes to one language variant by including hsm_id', async () => {
    // This is THE bug the plan flagged: without hsm_id, Meta deletes
    // every language variant of `name`. Verifying it's always sent.
    await deleteMessageTemplate({
      wabaId: 'W',
      accessToken: 't',
      name: 'order_confirmation',
      metaTemplateId: '12345',
    });
    const [url] = fetchMock.mock.calls[0];
    expect(url).toContain('name=order_confirmation');
    expect(url).toContain('hsm_id=12345');
  });

  it('treats 404 as a no-op (template already gone on Meta)', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(404, { error: { message: 'not found' } }),
    );
    await expect(
      deleteMessageTemplate({
        wabaId: 'W',
        accessToken: 't',
        name: 'x',
        metaTemplateId: 'y',
      }),
    ).resolves.toBeUndefined();
  });

  it('treats Graph "object does not exist" (400, code 100/33) as a no-op', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(400, {
        error: {
          message:
            "Unsupported post request. Object with ID '1068514452188717' does not exist, cannot be loaded due to missing permissions, or does not support this operation.",
          code: 100,
          error_subcode: 33,
        },
      }),
    );
    await expect(
      deleteMessageTemplate({
        wabaId: 'W',
        accessToken: 't',
        name: 'x',
        metaTemplateId: 'y',
      }),
    ).resolves.toBeUndefined();
  });

  const del = () =>
    deleteMessageTemplate({ wabaId: 'W', accessToken: 't', name: 'x', metaTemplateId: 'y' });

  it('treats code 100 "template not found" (delete by name) as a no-op', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(400, { error: { message: 'Template name not found', code: 100 } }),
    );
    await expect(del()).resolves.toBeUndefined();
  });

  it('still throws on other code-100 errors (bad params are real failures)', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(400, { error: { message: '(#100) Invalid parameter', code: 100 } }),
    );
    await expect(del()).rejects.toThrow(/Invalid parameter/);
  });

  it('still throws on "does not exist" text without code 100', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(400, { error: { message: 'does not exist', code: 190 } }),
    );
    await expect(del()).rejects.toThrow(/does not exist/);
  });

  it('throws permission errors (code 200) so the local row is kept', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(403, { error: { message: 'Permissions error', code: 200 } }),
    );
    await expect(del()).rejects.toMatchObject({ status: 403, code: 200 });
  });

  it('throws the generic message when the error body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad Gateway</html>', { status: 400 }));
    await expect(del()).rejects.toThrow('Meta API error: 400');
  });

  it('preserves Meta message after the body was peeked (clone)', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(400, { error: { message: 'Rate limit hit', code: 4 } }),
    );
    await expect(del()).rejects.toThrow('Rate limit hit');
  });

  it('throws on non-404 errors', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(500, { error: { message: 'boom' } }),
    );
    await expect(
      deleteMessageTemplate({
        wabaId: 'W',
        accessToken: 't',
        name: 'x',
        metaTemplateId: 'y',
      }),
    ).rejects.toThrow(/boom/);
  });
});

describe('deleteMessageTemplateForRow (stale meta_template_id recovery)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const invalidParam = () =>
    errorResponse(400, { error: { message: 'Invalid parameter', code: 100 } });
  const list = (data: unknown[]) => okResponse({ data });
  const row = (language: string | null = 'en_US') =>
    deleteMessageTemplateForRow({
      wabaId: 'W',
      accessToken: 't',
      name: 'mcq',
      metaTemplateId: 'STALE',
      language,
    });

  it('succeeds directly when the stored id is valid (single call)', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ success: true }));
    await expect(row()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats the template as gone when no template of that name exists', async () => {
    fetchMock.mockResolvedValueOnce(invalidParam()).mockResolvedValueOnce(list([]));
    await expect(row()).resolves.toBeUndefined();
    const [lookupUrl, init] = fetchMock.mock.calls[1];
    expect(lookupUrl).toContain('/W/message_templates');
    expect(lookupUrl).toContain('name=mcq');
    expect(init?.method).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ignores fuzzy name matches from Meta (mcq_v2 is not mcq)', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(list([{ id: 'OTHER', name: 'mcq_v2', language: 'en_US' }]));
    await expect(row()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries with the current id of the same-language variant', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(
        list([
          { id: 'HI', name: 'mcq', language: 'hi' },
          { id: 'FRESH', name: 'mcq', language: 'en_US' },
        ]),
      )
      .mockResolvedValueOnce(okResponse({ success: true }));
    await expect(row('EN_US')).resolves.toBeUndefined();
    const [retryUrl, init] = fetchMock.mock.calls[2];
    expect(init.method).toBe('DELETE');
    expect(retryUrl).toContain('hsm_id=FRESH');
    expect(retryUrl).not.toContain('hsm_id=HI');
  });

  it('never deletes a different language variant', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(list([{ id: 'HI', name: 'mcq', language: 'hi' }]));
    await expect(row('en_US')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('without a language, retries only when exactly one variant exists', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(list([{ id: 'ONLY', name: 'mcq', language: 'en_US' }]))
      .mockResolvedValueOnce(okResponse({ success: true }));
    await expect(row(null)).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[2][0]).toContain('hsm_id=ONLY');
  });

  it('without a language and several variants, surfaces the original error', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(
        list([
          { id: 'A', name: 'mcq', language: 'en_US' },
          { id: 'B', name: 'mcq', language: 'hi' },
        ]),
      );
    await expect(row(null)).rejects.toThrow('Invalid parameter');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces the original error when Meta lists the same id it just rejected', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(list([{ id: 'STALE', name: 'mcq', language: 'en_US' }]));
    await expect(row()).rejects.toThrow('Invalid parameter');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces the original error when the lookup itself fails', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(errorResponse(403, { error: { message: 'No permission', code: 200 } }));
    await expect(row()).rejects.toThrow('Invalid parameter');
  });

  it('surfaces a failure of the retried delete', async () => {
    fetchMock
      .mockResolvedValueOnce(invalidParam())
      .mockResolvedValueOnce(list([{ id: 'FRESH', name: 'mcq', language: 'en_US' }]))
      .mockResolvedValueOnce(errorResponse(500, { error: { message: 'boom', code: 2 } }));
    await expect(row()).rejects.toThrow('boom');
  });

  it('does not look anything up for non-100 errors', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(403, { error: { message: 'Permissions error', code: 200 } }),
    );
    await expect(row()).rejects.toThrow('Permissions error');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not look anything up when the row has no meta id', async () => {
    fetchMock.mockResolvedValueOnce(invalidParam());
    await expect(
      deleteMessageTemplateForRow({ wabaId: 'W', accessToken: 't', name: 'mcq' }),
    ).rejects.toThrow('Invalid parameter');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
