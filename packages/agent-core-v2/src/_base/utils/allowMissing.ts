import { z } from 'zod';

export const allowMissing = <T extends z.ZodType>(schema: T) => z.preprocess((value) => value, schema);
