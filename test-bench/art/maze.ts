import type { Bitmap } from '../../src/index.ts'
import { HEIGHT, paint, random } from './paint.ts'

const CELL = 16
const ROWS = HEIGHT / CELL
const WALL = 3

export interface Maze {
  columns: number
  /** Whether you can go right or down from a cell, by `column * ROWS + row`. */
  right: boolean[]
  down: boolean[]
}

/** Makes a maze in which every two cells are joined by exactly one path. */
export function makeMaze(columns: number, seed: number): Maze {
  const next = random(seed)
  const size = columns * ROWS
  const maze: Maze = {
    columns,
    right: Array.from({ length: size }, () => false),
    down: Array.from({ length: size }, () => false),
  }
  const visited = new Set([0])
  const path = [0]
  while (path.length > 0) {
    const cell = path.at(-1)!
    const steps = neighbours(cell, columns).filter((step) => !visited.has(step))
    const step = steps[Math.floor(next() * steps.length)]
    if (step === undefined) {
      path.pop()
      continue
    }
    const first = Math.min(cell, step)
    if (Math.abs(cell - step) === 1) maze.down[first] = true
    else maze.right[first] = true
    visited.add(step)
    path.push(step)
  }
  return maze
}

function neighbours(cell: number, columns: number): number[] {
  const row = cell % ROWS
  const column = Math.floor(cell / ROWS)
  const cells: number[] = []
  if (row > 0) cells.push(cell - 1)
  if (row < ROWS - 1) cells.push(cell + 1)
  if (column > 0) cells.push(cell - ROWS)
  if (column < columns - 1) cells.push(cell + ROWS)
  return cells
}

/** Draws a maze as several labels that join up. The way in is top left, the way out bottom right. */
export function mazeLabels(count: number, columnsPerLabel = 15, seed = 2026): Bitmap[] {
  const maze = makeMaze(count * columnsPerLabel, seed)
  return Array.from({ length: count }, (_, index) =>
    paint(columnsPerLabel * CELL, (c) => {
      c.translate(-index * columnsPerLabel * CELL, 0)
      drawMaze(c, maze)
    }),
  )
}

function drawMaze(c: CanvasRenderingContext2D, maze: Maze): void {
  const width = maze.columns * CELL
  c.fillRect(0, 0, width, WALL)
  c.fillRect(0, HEIGHT - WALL, width, WALL)
  c.fillRect(0, CELL, WALL, HEIGHT - CELL)
  c.fillRect(width - WALL, 0, WALL, HEIGHT - CELL)
  for (let column = 0; column < maze.columns; column++) {
    for (let row = 0; row < ROWS; row++) {
      const cell = column * ROWS + row
      const [x, y] = [column * CELL, row * CELL]
      if (column < maze.columns - 1 && !maze.right[cell]) c.fillRect(x + CELL - 1, y, WALL, CELL)
      if (row < ROWS - 1 && !maze.down[cell]) c.fillRect(x, y + CELL - 1, CELL, WALL)
    }
  }
}
