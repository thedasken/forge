export interface Note {
  text: string;
}

export interface NoteRepository {
  save(note: Note): Promise<Note>;
}
