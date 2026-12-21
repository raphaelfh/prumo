/**
 * TypeScript types for the data extraction module
 *
 * This file defines all interfaces and types required for the
 * structured data extraction system.
 *
 * Includes Zod schemas for runtime validation.
 */

import {z} from 'zod';

import type {OptionItem} from '@/lib/extraction/options';

// =================== ENUMS ===================

export type ExtractionFieldType = 'text' | 'number' | 'date' | 'select' | 'multiselect' | 'boolean';
export type ExtractionCardinality = 'one' | 'many';

/**
 * How a field is labelled for the analysis dataset (roadmap spec 5.11). A role
 * only names the field's column; prumo calculates nothing from it. Mirrors the
 * backend `ANALYSIS_ROLES` and the CHECK on `extraction_fields`.
 */
export const ANALYSIS_ROLES = [
  'estimate',
  'lower',
  'upper',
  'se',
  'n',
  'events',
  'cohort',
  'model',
  'timepoint',
  'outcome',
  'none',
] as const;
export type AnalysisRole = (typeof ANALYSIS_ROLES)[number];
/** Backend bound on the free-text `measure`. */
export const ANALYSIS_MEASURE_MAX = 80;
/**
 * Extraction value type by field type
 * Ensures type safety instead of using `any`
 */
export type ExtractionValue = 
  | string      // text, select
  | number      // number
  | Date        // date
  | string[]    // multiselect
  | boolean     // boolean
    | null;       // unfilled values

// =================== ENTITIES AND FIELDS ===================

export interface ExtractionEntityType {
  id: string;
  template_id: string;
  name: string;
  label: string;
  description: string | null;
  parent_entity_type_id: string | null;
  cardinality: ExtractionCardinality;
  sort_order: number;
  is_required: boolean;
  /**
   * Entry noun (B-8, entry-group train): set on every repeating section
   * created since the noun became required; NULL on legacy rows, which
   * consumers read through ``DEFAULT_ENTRY_NOUN``. Required (not optional)
   * so hand-written mirrors and adapters cannot silently drop it.
   */
  entry_label: string | null;
  created_at: string;
}

/**
 * Entity type joined with its fields list — the shape the form needs to
 * render. Lives at the type layer instead of being redeclared in every
 * consumer.
 */
export interface ExtractionEntityTypeWithFields extends ExtractionEntityType {
  fields: ExtractionField[];
}

export interface ExtractionField {
  id: string;
  entity_type_id: string;
  name: string;
  label: string;
  description: string | null;
  field_type: ExtractionFieldType;
  is_required: boolean;
  validation_schema: any;
  allowed_values: OptionItem[] | null;
  unit: string | null;
    allowed_units: string[] | null; // Configurable alternative units for number fields
    llm_description: string | null; // Specific instruction for AI extraction
  sort_order: number;
  created_at: string;
    // "Other (specify)" support inline
  allow_other?: boolean;
  other_label?: string | null;
  other_placeholder?: string | null;
  // ADR-0016 per-field disposition flags. `allows_no_information` defaults ON
  // (migration 0062) — absent means the marker was available.
  allows_not_applicable?: boolean;
  allows_not_evaluated?: boolean;
  allows_no_information?: boolean;
  /** 0059: this field's value identifies one entry of a repeating section.
   * The run form labels its add/rename inputs with this field and stamps
   * `metadata.entity_key` from it (see `lib/extraction/entryKey.ts`). */
  is_entity_key?: boolean;
  /** Analysis mapping (migration 0101). Absent or null means not mapped. */
  analysis_role?: AnalysisRole | null;
  measure?: string | null;
}

// =================== INSTANCES AND VALUES ===================

export interface ExtractionInstance {
  id: string;
  project_id: string;
  article_id: string;
  template_id: string;
  entity_type_id: string;
  parent_instance_id: string | null;
  label: string;
  sort_order: number;
  metadata: any;
  created_by: string;
  created_at: string;
  updated_at: string;
}


// =================== ZOD SCHEMAS (Runtime validation) ===================

/** Mirrors backend `OptionItem`: `value` is the stored code, `label` what a person reads. */
const OptionItemSchema = z.object({
  value: z.string().min(1).max(100),
  label: z.string().min(1).max(100),
}).strict();

/**
 * Zod schema for extraction field validation
 * Used when creating or editing fields
 */
export const ExtractionFieldSchema = z.object({
  name: z.string()
      .regex(/^[a-z][a-z0-9_]*$/, 'Name must be in snake_case (e.g. field_example)')
      .min(2, 'Name must be at least 2 characters')
      .max(50, 'Name must be at most 50 characters'),
  
  label: z.string()
      .min(1, 'Label is required')
      .max(100, 'Label must be at most 100 characters'),
  
  description: z.string()
      .max(500, 'Description must be at most 500 characters')
    .optional()
    .nullable(),
  
  field_type: z.enum(['text', 'number', 'date', 'select', 'multiselect', 'boolean'], {
      error: 'Invalid field type',
  }),
  
  is_required: z.boolean().default(false),
  
  unit: z.string()
      .max(50, 'Unit must be at most 50 characters')
    .optional()
    .nullable(),
  
  allowed_units: z.array(z.string().max(50))
      .min(1, 'Must have at least one alternative unit')
      .max(20, 'Maximum of 20 alternative units')
    .optional()
    .nullable()
    .refine(
      (units) => {
        if (!units) return true;
        const unique = new Set(units);
        return unique.size === units.length;
      },
        {message: 'Units cannot have duplicates'}
    ),
  
  llm_description: z.string()
      .max(1000, 'AI instruction must be at most 1000 characters')
    .optional()
    .nullable(),
  
  allowed_values: z.array(OptionItemSchema)
      .min(1, 'Must have at least one allowed value')
      .max(100, 'Maximum of 100 allowed values')
    .optional()
    .nullable()
    .refine(
      (values) => !values || new Set(values.map((o) => o.value)).size === values.length,
        {message: 'Allowed values cannot have duplicates'}
    ),

  // "Other (specify)" support
  allow_other: z.boolean().optional(),
  // No default: a .default() wrapped in .optional() never fires (dead
  // code, removed at B-7) — the runtime fallback is the English copy key.
  other_label: z.string()
      .max(100, '"Other" label must be at most 100 characters')
    .optional()
    .nullable(),
  other_placeholder: z.string()
      .max(200, 'Placeholder must be at most 200 characters')
    .optional()
    .nullable(),

  // ADR-0016 per-field disposition flags. Optional with no schema default:
  // writers set an explicit boolean and the DB column's server_default
  // backfills. An absent `allows_no_information` means the marker was
  // available, unlike its two siblings (it was universal before 0062).
  allows_not_applicable: z.boolean().optional(),
  allows_not_evaluated: z.boolean().optional(),
  allows_no_information: z.boolean().optional(),

  // 0059: this field's value identifies an instance of a repeating
  // section. At most one per section — the API refuses a second with a
  // 409, so the UI offers it as a single choice rather than a checkbox
  // per field.
  is_entity_key: z.boolean().optional(),

  // 0101: analysis mapping. Both clearable with null; the role only labels
  // the field for the analysis table and computes nothing.
  analysis_role: z.enum(ANALYSIS_ROLES).nullable().optional(),
  measure: z.string().max(ANALYSIS_MEASURE_MAX).nullable().optional(),

  validation_schema: z.record(z.string(), z.any())
    .optional()
    .nullable(),
  
  sort_order: z.number()
      .int('Order must be an integer')
      .min(0, 'Order must be greater than or equal to 0')
    .default(0),
});

/**
 * Inferred type from Zod schema
 */
type ExtractionFieldInput = z.infer<typeof ExtractionFieldSchema>;

/**
 * Partial type for update (all fields optional)
 */
export type ExtractionFieldUpdate = Partial<ExtractionFieldInput>;

/**
 * Type for DB insert (adds entity_type_id)
 */
export interface ExtractionFieldInsert extends Omit<ExtractionFieldInput, 'sort_order'> {
  entity_type_id: string;
  sort_order?: number;
  allowed_units?: string[] | null;
}

// =================== FIELD MANAGEMENT TYPES ===================

/**
 * User role in the project (for permission control)
 */
export type ProjectMemberRole = 'manager' | 'reviewer' | 'viewer' | 'consensus';

/**
 * Result of permission check
 */
export interface PermissionCheckResult {
  canView: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canCreate: boolean;
  role: ProjectMemberRole | null;
  message?: string;
}

