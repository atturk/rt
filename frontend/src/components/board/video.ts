/** In lavagna si incorporano solo video di YouTube e Vimeo: stessi link che Excalidraw sa aprire. */
const YOUTUBE = /^(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:embed\/|watch\?v=|shorts\/|playlist\?list=)|youtu\.be\/)[\w-]+\S*$/
const VIMEO = /^(?:https?:\/\/)?(?:www\.|player\.)?vimeo\.com\/(?:video\/)?\d+\/?(?:[?#]\S*)?$/

export const isVideoLink = (link: string) => YOUTUBE.test(link.trim()) || VIMEO.test(link.trim())
