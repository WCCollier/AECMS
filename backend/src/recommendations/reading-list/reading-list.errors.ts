import { HttpException } from '@nestjs/common';

/** Same body shape as the admin errors: `{ statusCode, code, message, ...extra }` (PRD 17, 8.9.1 and 9.4). */
export const readingListError = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  new HttpException({ statusCode: status, code, message, ...extra }, status);

export const readingListDisabled = () => readingListError(404, 'reading_list_disabled', 'Not found');
