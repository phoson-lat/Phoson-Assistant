import { createContext, type ReactNode } from 'react'

/*
 * How markdown shows images and links that name files in the agent's sandbox, such as
 * ![chart](viz/chart.png). The chat provides it with the files the agent shared; without
 * it such paths show as unavailable rather than as broken requests to this app.
 */
export type LocalFiles = {
  image: (path: string, alt: string | undefined) => ReactNode
  link: (path: string, children: ReactNode) => ReactNode
}

export const LocalFilesContext = createContext<LocalFiles | null>(null)
