import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page">
      <header className="page__head">
        <h1 className="page__title">찾는 화면이 없어요</h1>
        <p className="page__lede">
          주소가 바뀌었거나 마감된 공고일 수 있어요.{" "}
          <Link className="link" href="/">
            오늘 공고로 돌아가기
          </Link>
        </p>
      </header>
    </div>
  );
}
