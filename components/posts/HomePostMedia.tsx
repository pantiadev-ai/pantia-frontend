/* 入口（/）のつぶやきのカードに出す写真・動画。写真は最大4枚で、動画とは一緒に付かない（DB の決まり）。
   写真を押すとカード全体のリンクでつぶやきが開く。動画だけはリンクより上に置き、その場で再生できるようにする。 */
import { postImage } from "@/lib/storage";
import { videoOf } from "./data";
import PostVideo from "./PostVideo";
import "./home-post-media.css";

export type HomePostMediaProps = {
  imagePaths: string[];
  videoPath: string | null;
  posterPath: string | null;
};

export default function HomePostMedia({ imagePaths, videoPath, posterPath }: HomePostMediaProps) {
  const video = videoOf(videoPath, posterPath);
  if (video) {
    return (
      <div className="home-post-media">
        <PostVideo url={video.url} posterUrl={video.posterUrl} className="cat-over" />
      </div>
    );
  }
  const images = imagePaths.map((p) => postImage(p)).filter((u): u is string => !!u);
  if (images.length === 0) return null;
  return (
    <div className="home-post-media" data-count={images.length}>
      {images.map((url, i) => (
        <img key={url} src={url} alt={`写真${i + 1}`} loading="lazy" />
      ))}
    </div>
  );
}
