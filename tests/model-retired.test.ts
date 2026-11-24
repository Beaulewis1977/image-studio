// A model past its shutdown date is said plainly as retired (Phase 8, A13):
// the common `model_retired` kind, not "can't use that model".

import { describe, expect, it } from 'vitest'
import {
  classifyApiError,
  classifyResponseError,
  retiredModel
} from '../src/main/providers/openai/errors'

const notFound = (model: string) => ({
  error: {
    code: 'model_not_found',
    type: 'invalid_request_error',
    message: `The model \`${model}\` does not exist or you do not have access to it.`
  }
})

describe('a retired model', () => {
  it('is found by its shutdown date in the bundled map', () => {
    expect(retiredModel('The model `gpt-image-1` does not exist', '2026-11-24')).toMatchObject({
      model: 'gpt-image-1',
      date: '2026-10-23'
    })
    // A planned shutdown that hasn't come yet, and on its day.
    expect(retiredModel("The model 'gpt-image-1.5' does not exist", '2026-11-24')).toBeNull()
    expect(retiredModel('The model "gpt-image-1.5" does not exist', '2026-12-01')).toMatchObject({
      label: 'GPT Image 1.5'
    })
    expect(
      retiredModel('The model `gpt-image-2.6-sunburst` does not exist', '2030-01-01')
    ).toBeNull()
    expect(retiredModel('no model named here', '2030-01-01')).toBeNull()
    expect(retiredModel(undefined)).toBeNull()
  })

  it('an HTTP or a response error for it says retired, not a key problem', () => {
    const http = classifyApiError(404, notFound('dall-e-3'))
    expect(http).toMatchObject({
      kind: 'model_retired',
      title: 'Model retired',
      retryable: false,
      status: 404
    })
    expect(http.message).toMatch(/shut down on 2026-05-12/)
    const sse = classifyResponseError({
      code: 'model_not_found',
      message: 'The model `gpt-image-1` does not exist or you do not have access to it.'
    })
    expect(sse).toMatchObject({ kind: 'model_retired', code: 'model_not_found' })
  })

  it('a model that is only unavailable stays "not found"', () => {
    expect(classifyApiError(404, notFound('gpt-image-2.6-sunburst')).kind).toBe('not_found')
    expect(classifyApiError(404, notFound('some-new-model')).kind).toBe('not_found')
  })
})
