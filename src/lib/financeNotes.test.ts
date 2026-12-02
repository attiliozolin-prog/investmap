import { describe, it, expect } from 'vitest';
import { notesToDB, notesPatchToDB } from './financeNotes';

describe('notesToDB', () => {
  it('mantém texto', () => {
    expect(notesToDB('Valor estimado')).toBe('Valor estimado');
  });
  it('apara espaços', () => {
    expect(notesToDB('  ok  ')).toBe('ok');
  });
  it('vazio, só espaços, undefined e null viram null', () => {
    expect(notesToDB('')).toBeNull();
    expect(notesToDB('   ')).toBeNull();
    expect(notesToDB(undefined)).toBeNull();
    expect(notesToDB(null)).toBeNull();
  });
});

describe('notesPatchToDB', () => {
  it('sem a chave notes não mexe na coluna', () => {
    expect(notesPatchToDB({ value: 10 })).toEqual({});
  });
  it('notes undefined apaga a observação', () => {
    expect(notesPatchToDB({ notes: undefined })).toEqual({ notes: null });
  });
  it('notes com texto grava o texto', () => {
    expect(notesPatchToDB({ notes: 'oi' })).toEqual({ notes: 'oi' });
  });
});
