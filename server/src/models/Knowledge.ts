import { Schema, model, Types } from 'mongoose';
export const DOC_TYPES = ['guideline', 'government_report', 'technical', 'historical_report', 'other'] as const;

const doc = new Schema({
  title: { type: String, required: true, maxlength: 200 }, publisher: { type: String, required: true, maxlength: 200 },
  docType: { type: String, enum: DOC_TYPES, default: 'other', index: true },
  sourceUrl: { type: String, maxlength: 1000 }, licence: { type: String, required: true, maxlength: 300 }, docDate: Date,
  sha256: { type: String, required: true, unique: true }, charCount: Number, chunkCount: Number, tokenCount: Number,
  embedding: { status: { type: String, enum: ['none', 'complete', 'failed'], default: 'none' }, model: String, error: String },
  uploadedBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const KnowledgeDoc = model('KnowledgeDoc', doc);

const chunk = new Schema({
  doc: { type: Types.ObjectId, ref: 'KnowledgeDoc', required: true, index: true }, idx: Number, text: { type: String, required: true },
  start: Number, end: Number, len: Number,
  terms: { type: Schema.Types.Mixed, select: false },       // { term: count } for BM25
  termList: { type: [String], index: true, select: false },  // prefilter
  embedding: { type: [Number], select: false },
});
export const KnowledgeChunk = model('KnowledgeChunk', chunk);
