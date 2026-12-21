import Link from "next/link";
import { FileQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";

export default function NotFound() {
  return (
    <main className="flex min-h-svh items-center justify-center bg-muted/40 p-6">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <div className="mx-auto mb-2 flex size-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <FileQuestion className="size-5" />
          </div>
          <CardTitle>Page not found</CardTitle>
          <CardDescription>
            The page you&apos;re looking for doesn&apos;t exist or may have been moved.
          </CardDescription>
        </CardHeader>
        <CardFooter className="justify-center">
          <Button nativeButton={false} render={<Link href="/">Return to Tandem</Link>} />
        </CardFooter>
      </Card>
    </main>
  );
}
