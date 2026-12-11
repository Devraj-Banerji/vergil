// Where the final benchmark (M9) keeps its clones, sessions and private files, outside this repository.
import { homedir } from "node:os";
import { join } from "node:path";

export const M9 = join(homedir(), "vergil-bench", "m9");
